// 태양광 발전 기록 (나만 보기)
// - 보기/저장/지우기 모두 관리자 비밀번호(ADMIN_PASSWORD)가 있어야 해요.
// - 숫자는 Redis에만 저장해요. 코드(GitHub)에는 발전 기록이 들어가지 않아요.
// - 비밀번호를 여러 번 틀리면 잠시 막아요(_guard.js).
//
// 저장 구조
//   solar:cfg          {"name":"OO발전소","capKw":100}
//   solar:years        연도 모음 (SET)
//   solar:y:2026       해시: 월(1~12) → {"kwh":10000,"smpPrice":100,"recPrice":70000,"paid":"3월 15일","smpAmt":1100000,"recCnt":12}
//                      smpAmt, recCnt 는 고지서 값과 다를 때만 직접 적는 값(없으면 화면에서 자동 계산)
import { isAdmin, adminConfigured, json } from "./_auth.js";
import { redis, redisReady } from "./_redis.js";
import { tooManyFails, noteFail, LOCKED_MSG } from "./_guard.js";

const CFG = "solar:cfg", YEARS = "solar:years", Y = (y) => `solar:y:${y}`;
const DEFAULT_CFG = { name: "태양광 발전소", capKw: 0 };

const num = (v, max, digits = 2) => {
  if (v === "" || v === null || v === undefined) return null;
  const n = Number(String(v).replace(/[,\s원]/g, ""));
  if (!isFinite(n) || n < 0 || n > max) throw new Error("BAD");
  return Math.round(n * 10 ** digits) / 10 ** digits;
};
const text = (v, max) => String(v ?? "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, max);
const validYear = (y) => Number.isInteger(y) && y >= 2000 && y <= 2100;
const validMonth = (m) => Number.isInteger(m) && m >= 1 && m <= 12;

// 한 달 기록 정리 (발전량 없으면 저장하지 않아요)
function cleanEntry(e) {
  const out = {
    kwh: num(e.kwh, 10_000_000, 1),
    smpPrice: num(e.smpPrice, 100_000, 2),
    recPrice: num(e.recPrice, 10_000_000, 0),
    paid: text(e.paid, 20),
    smpAmt: num(e.smpAmt, 10_000_000_000, 0),
    recCnt: num(e.recCnt, 1_000_000, 0),
  };
  if (out.kwh === null) throw new Error("NO_KWH");
  for (const k of Object.keys(out)) if (out[k] === null || out[k] === "") delete out[k];
  return out;
}

async function load(year) {
  const [cfgRaw, flat, years] = await redis([["GET", CFG], ["HGETALL", Y(year)], ["SMEMBERS", YEARS]]);
  let cfg = DEFAULT_CFG;
  try { if (cfgRaw) cfg = { ...DEFAULT_CFG, ...JSON.parse(cfgRaw) }; } catch {}
  const months = {};
  for (let i = 0; i + 1 < (flat || []).length; i += 2) {
    try { months[flat[i]] = JSON.parse(flat[i + 1]); } catch {}
  }
  return { cfg, year, months, years: (years || []).map(Number).filter(validYear).sort((a, b) => a - b) };
}

export async function POST(request) {
  if (!redisReady()) return json({ error: "저장소가 연결되지 않았어요." }, 503);
  if (!adminConfigured()) return json({ error: "관리자 비밀번호가 아직 설정되지 않았어요." }, 503);
  if (await tooManyFails(request)) return json({ error: LOCKED_MSG }, 429);
  let b = {};
  try { b = await request.json(); } catch {}
  if (!isAdmin(b.pw)) { await noteFail(request); return json({ error: "비밀번호가 맞지 않아요." }, 401); }

  const year = Number(b.year);
  try {
    if (b.action === "cfg") {
      const cfg = { name: text(b.cfg && b.cfg.name, 40) || DEFAULT_CFG.name, capKw: num(b.cfg && b.cfg.capKw, 100_000, 2) || 0 };
      await redis([["SET", CFG, JSON.stringify(cfg)]]);
      return json({ ok: true, cfg });
    }
    if (!validYear(year)) return json({ error: "연도가 올바르지 않아요." }, 400);

    if (!b.action || b.action === "load") return json(await load(year));

    if (b.action === "save") {
      const m = Number(b.month);
      if (!validMonth(m)) return json({ error: "월이 올바르지 않아요." }, 400);
      const e = cleanEntry(b.entry || {});
      await redis([["HSET", Y(year), String(m), JSON.stringify(e)], ["SADD", YEARS, String(year)]]);
      return json(await load(year));
    }

    if (b.action === "bulk") {
      const list = Array.isArray(b.entries) ? b.entries.slice(0, 12) : [];
      if (!list.length) return json({ error: "넣을 내용이 없어요." }, 400);
      const flat = [];
      for (const e of list) {
        const m = Number(e.month);
        if (!validMonth(m)) return json({ error: `월이 올바르지 않아요: ${text(e.month, 5)}` }, 400);
        flat.push(String(m), JSON.stringify(cleanEntry(e)));
      }
      await redis([["HSET", Y(year), ...flat], ["SADD", YEARS, String(year)]]);
      return json(await load(year));
    }

    if (b.action === "del") {
      const m = Number(b.month);
      if (!validMonth(m)) return json({ error: "월이 올바르지 않아요." }, 400);
      await redis([["HDEL", Y(year), String(m)]]);
      return json(await load(year));
    }

    return json({ error: "잘못된 요청이에요." }, 400);
  } catch (e) {
    if (e && e.message === "NO_KWH") return json({ error: "발전량을 넣어 주세요." }, 400);
    if (e && e.message === "BAD") return json({ error: "숫자가 올바르지 않아요." }, 400);
    return json({ error: "저장소와 연결하지 못했어요." }, 500);
  }
}
