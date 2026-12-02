// 태양광 발전 기록 (나만 보기) — 여러 발전소
// - 보기/저장/지우기 모두 관리자 비밀번호(ADMIN_PASSWORD)가 있어야 해요.
// - 숫자는 비공개 저장소(Redis)에만 있어요. 코드(GitHub, 공개)에는 발전 기록을 넣지 않아요.
// - 비밀번호를 여러 번 틀리면 잠시 막아요(_guard.js).
// - 계산은 _solar.js 한 곳에서 하고, 화면은 그 결과를 그대로 보여줘요.
//
// 요청: POST /api/solar  { pw, action, ... }
//   load        { year }                                  → 발전소 목록 + 그해 발전소별/전체 계산 + 연도별 합계(history)
//   save        { plantId, year, month, entry }           한 달 저장
//   bulk        { plantId, year, entries:[{month,...}] }  여러 달 저장
//   del         { plantId, year, month }                  한 달 지우기
//   plantAdd    { plant:{name,capKw,recWeight,defaultCosts} } 발전소 추가
//   plantUpdate { plantId, plant:{...} }                  발전소 정보 고치기
//   plantDel    { plantId }                               발전소와 그 기록 지우기
//   plantMove   { plantId, dir:-1|1 }                     순서 바꾸기
import { isAdmin, adminConfigured, json } from "./_auth.js";
import { redis, redisReady } from "./_redis.js";
import { tooManyFails, noteFail, LOCKED_MSG } from "./_guard.js";
import {
  COLORS, COST_KEYS, yKey, ysKey, validYear, validMonth, validId, newId,
  calcYear, getPlants, savePlants, getMonths, getYears,
} from "./_solar.js";

class Bad extends Error {}
const num = (v, max, digits = 2) => {
  if (v === "" || v === null || v === undefined) return null;
  const n = Number(String(v).replace(/[,\s원]/g, ""));
  if (!isFinite(n) || n < 0 || n > max) throw new Bad("숫자가 올바르지 않아요.");
  return Math.round(n * 10 ** digits) / 10 ** digits;
};
const text = (v, max) => String(v ?? "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, max);

function cleanEntry(e) {
  const out = {
    kwh: num(e.kwh, 100_000_000, 1),
    smpPrice: num(e.smpPrice, 100_000, 2),
    recPrice: num(e.recPrice, 10_000_000, 0),
    paid: text(e.paid, 20),
    smpAmt: num(e.smpAmt, 100_000_000_000, 0),
    recCnt: num(e.recCnt, 10_000_000, 0),
  };
  for (const k of COST_KEYS) out[k] = num(e[k], 10_000_000_000, 0); // 비용 4가지(선택)
  if (out.kwh === null) throw new Bad("발전량을 넣어 주세요.");
  for (const k of Object.keys(out)) if (out[k] === null || out[k] === "") delete out[k];
  return out;
}
function cleanPlant(p, fallbackName) {
  const w = num(p && p.recWeight, 10, 2);
  const dc = (p && p.defaultCosts) || {}, defaultCosts = {};
  for (const k of COST_KEYS) { const v = num(dc[k], 10_000_000_000, 0); if (v) defaultCosts[k] = v; }
  return {
    name: text(p && p.name, 40) || fallbackName,
    capKw: num(p && p.capKw, 1_000_000, 2) || 0,
    recWeight: w || 1.2,
    defaultCosts,
    noRec: !!(p && p.noRec), // REC 발급 안 됨
  };
}

// 한 해 전체 + 연도별 합계
async function load(year) {
  const plants = await getPlants();
  const SUMK = ["kwh", "smpAmt", "recAmt", "total", "cost", "net"];
  const byPlant = {}, combined = { months: {}, totals: { kwh: 0, smpAmt: 0, recAmt: 0, total: 0, cost: 0, net: 0 } };
  const history = { years: [], byPlant: {}, combined: {} };
  const allYears = new Set([year]);
  for (const p of plants) {
    const ys = await getYears(p.id);
    ys.forEach((y) => allYears.add(y));
    history.byPlant[p.id] = {};
    for (const y of ys) {
      const r = calcYear(await getMonths(p.id, y), y, p);
      history.byPlant[p.id][y] = r.totals;
      if (y === year) byPlant[p.id] = r;
    }
    if (!byPlant[p.id]) byPlant[p.id] = calcYear({}, year, p);
    // 전체(모든 발전소) 월별 합치기
    for (const [m, v] of Object.entries(byPlant[p.id].months)) {
      const c = (combined.months[m] ||= { kwh: 0, smpAmt: 0, recAmt: 0, total: 0, cost: 0, net: 0, byPlant: {} });
      for (const k of SUMK) c[k] += v.calc[k];
      c.byPlant[p.id] = v.calc.total;
    }
  }
  for (const c of Object.values(combined.months)) for (const k of SUMK) combined.totals[k] += c[k];
  history.years = [...allYears].sort((a, b) => a - b);
  for (const y of history.years) {
    const t = { kwh: 0, total: 0, cost: 0, net: 0, months: 0 };
    for (const p of plants) { const h = history.byPlant[p.id][y]; if (h) { t.kwh += h.kwh; t.total += h.total; t.cost += h.cost; t.net += h.net; t.months = Math.max(t.months, h.months); } }
    history.combined[y] = t;
  }
  return { plants, year, years: history.years, byPlant, combined, history };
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
    if (!validYear(year)) throw new Bad("연도가 올바르지 않아요.");
    const act = b.action || "load";
    if (act === "load") return json(await load(year));

    const plants = await getPlants();
    const find = (id) => { if (!validId(id)) throw new Bad("발전소를 찾을 수 없어요."); const i = plants.findIndex((p) => p.id === id); if (i < 0) throw new Bad("발전소를 찾을 수 없어요."); return i; };

    if (act === "plantAdd") {
      if (plants.length >= 30) throw new Bad("발전소는 30곳까지 넣을 수 있어요.");
      const used = new Set(plants.map((p) => p.color));
      const p = { id: newId(), ...cleanPlant(b.plant, `발전소 ${plants.length + 1}`), color: COLORS.find((c) => !used.has(c)) || COLORS[plants.length % COLORS.length] };
      plants.push(p); await savePlants(plants);
      return json({ ...(await load(year)), newPlantId: p.id });
    }
    if (act === "plantUpdate") {
      const i = find(b.plantId);
      plants[i] = { ...plants[i], ...cleanPlant(b.plant, plants[i].name) };
      await savePlants(plants); return json(await load(year));
    }
    if (act === "plantMove") {
      const i = find(b.plantId), j = i + (Number(b.dir) < 0 ? -1 : 1);
      if (j >= 0 && j < plants.length) { [plants[i], plants[j]] = [plants[j], plants[i]]; await savePlants(plants); }
      return json(await load(year));
    }
    if (act === "plantDel") {
      const i = find(b.plantId), id = plants[i].id;
      const ys = await getYears(id);
      plants.splice(i, 1); await savePlants(plants);
      const keys = ys.map((y) => yKey(id, y)).concat(ysKey(id));
      await redis([["DEL", ...keys]]);
      return json(await load(year));
    }

    const id = plants[find(b.plantId)].id;
    if (act === "save") {
      const m = Number(b.month); if (!validMonth(m)) throw new Bad("월이 올바르지 않아요.");
      await redis([["HSET", yKey(id, year), String(m), JSON.stringify(cleanEntry(b.entry || {}))], ["SADD", ysKey(id), String(year)]]);
      return json(await load(year));
    }
    if (act === "bulk") {
      const list = Array.isArray(b.entries) ? b.entries.slice(0, 12) : [];
      if (!list.length) throw new Bad("넣을 내용이 없어요.");
      const flat = [];
      for (const e of list) { const m = Number(e.month); if (!validMonth(m)) throw new Bad("월이 올바르지 않아요."); flat.push(String(m), JSON.stringify(cleanEntry(e))); }
      await redis([["HSET", yKey(id, year), ...flat], ["SADD", ysKey(id), String(year)]]);
      return json(await load(year));
    }
    if (act === "del") {
      const m = Number(b.month); if (!validMonth(m)) throw new Bad("월이 올바르지 않아요.");
      await redis([["HDEL", yKey(id, year), String(m)]]);
      return json(await load(year));
    }
    throw new Bad("잘못된 요청이에요.");
  } catch (e) {
    if (e instanceof Bad) return json({ error: e.message }, 400);
    return json({ error: "저장소와 연결하지 못했어요." }, 500);
  }
}
