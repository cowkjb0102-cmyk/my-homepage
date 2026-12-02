// 태양광: 저장 구조와 계산 (api/solar.js 가 사용)
// 계산은 여기 한 곳에서만 해요. 앞으로 다른 화면(요약, 그래프 등)에서도 이 결과를 그대로 쓰면 돼요.
//
// 저장 구조 (Redis, 비공개)
//   solar:plants            [{"id":"ab12cd","name":"OO발전소","capKw":100,"recWeight":1.2,"color":"#E0A030",
//                             "defaultCosts":{"costMgmt":100000,...},"noRec":false}, ...]
//                           순서 = 화면 순서, defaultCosts = 새 달에 미리 채울 기본 비용, noRec = REC 발급 안 됨(REC 0으로 계산)
//   solar:p:<id>:years      그 발전소에 기록이 있는 연도 (SET)
//   solar:p:<id>:y:<연도>    해시: 월(1~12) → {"kwh":10000,"smpPrice":100,"recPrice":70000,"paid":"3월 15일","smpAmt":1100000,"recCnt":12,
//                            "costMgmt":100000,"costMon":10000,"costBook":50000,"costEtc":0}   ← 비용 4가지(관리비, 모니터링, 기장료, 기타)
//                           smpAmt, recCnt 는 고지서 값이 계산과 다를 때만 직접 넣는 값
//   (예전 한 발전소 구조 solar:cfg / solar:years / solar:y:<연도> 는 처음 한 번 새 구조로 복사하고, 원본은 백업으로 남겨요)
import { redis } from "./_redis.js";

export const VAT = 1.1;
export const COLORS = ["#E0A030", "#3FA285", "#5B7FD6", "#C8644B", "#8A6BC7", "#4AA3B8", "#B08A3E", "#D06A9A"];
const PLANTS = "solar:plants";
export const yKey = (id, y) => `solar:p:${id}:y:${y}`;
export const ysKey = (id) => `solar:p:${id}:years`;

export const validYear = (y) => Number.isInteger(y) && y >= 2000 && y <= 2100;
export const validMonth = (m) => Number.isInteger(m) && m >= 1 && m <= 12;
export const validId = (id) => typeof id === "string" && /^[a-z0-9]{6,12}$/.test(id);

export function newId() {
  const a = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(a, (x) => "abcdefghijklmnopqrstuvwxyz0123456789"[x % 36]).join("");
}

// ---------- 계산 ----------
export function daysIn(year, month) { return new Date(year, month, 0).getDate(); }

// 한 달 계산: 사진 속 표와 같은 방식
//   SMP금액 = 발전량 × SMP단가 × 1.1(부가세)  (고지서 값이 있으면 그 값)
//   REC개수 = 발전량 × REC가중치 ÷ 1000 (반올림)  (직접 넣은 값이 있으면 그 값)
//   REC금액 = REC개수 × REC단가,  월 합계 = SMP금액 + REC금액
//   평균발전시간 = 발전량 ÷ (설비용량 × 그달 날수)
// 매달 나가는 비용 4가지 (기록 필드 이름)
export const COST_KEYS = ["costMgmt", "costMon", "costBook", "costEtc"]; // 관리비, 모니터링 비용, 장부 기장료, 기타

export function calcMonth(e, year, month, plant) {
  const kwh = Number(e.kwh) || 0;
  const smpAuto = Math.floor(kwh * (Number(e.smpPrice) || 0) * VAT);
  // REC 미발급 발전소(예: 올해 새로 산 곳)는 REC 개수·금액을 항상 0으로 계산해요
  const noRec = !!plant.noRec;
  const recAuto = noRec ? 0 : Math.round((kwh * (Number(plant.recWeight) || 1.2)) / 1000);
  const smpAmt = e.smpAmt != null ? Number(e.smpAmt) : smpAuto;
  const recCnt = noRec ? 0 : (e.recCnt != null ? Number(e.recCnt) : recAuto);
  const recAmt = noRec ? 0 : recCnt * (Number(e.recPrice) || 0);
  const cap = Number(plant.capKw) || 0;
  const hours = cap ? Math.round((kwh / (cap * daysIn(year, month))) * 100) / 100 : null;
  const total = smpAmt + recAmt;
  const cost = COST_KEYS.reduce((s, k) => s + (Number(e[k]) || 0), 0); // 월 비용 합계
  return { kwh, smpAmt, smpAuto, recCnt, recAuto, recAmt, total, cost, net: total - cost, hours };
}

// 1년치 계산 + 합계
export function calcYear(months, year, plant) {
  const out = {}, t = { kwh: 0, smpAmt: 0, recCnt: 0, recAmt: 0, total: 0, cost: 0, net: 0, months: 0, hoursAvg: null };
  let hs = 0, hn = 0;
  for (let m = 1; m <= 12; m++) {
    const e = months[m];
    if (!e) continue;
    const c = calcMonth(e, year, m, plant);
    out[m] = { ...e, calc: c };
    t.kwh += c.kwh; t.smpAmt += c.smpAmt; t.recCnt += c.recCnt; t.recAmt += c.recAmt; t.total += c.total;
    t.cost += c.cost; t.net += c.net; t.months++;
    if (c.hours != null) { hs += c.hours; hn++; }
  }
  if (hn) t.hoursAvg = Math.round((hs / hn) * 100) / 100;
  return { months: out, totals: t };
}

// ---------- 저장소 ----------
const parse = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };

export async function getPlants() {
  const [raw] = await redis([["GET", PLANTS]]);
  if (raw) return parse(raw, []);
  return migrateOld();
}
export async function savePlants(list) { await redis([["SET", PLANTS, JSON.stringify(list)]]); }

// 예전(발전소 하나) 기록을 새 구조로 복사. 원본(solar:cfg, solar:y:*)은 지우지 않아요.
async function migrateOld() {
  const [lock] = await redis([["SET", "solar:migrating", "1", "NX", "EX", "30"]]);
  if (lock !== "OK") { // 다른 요청이 옮기는 중이면 잠깐 기다렸다 다시 읽기
    await new Promise((r) => setTimeout(r, 800));
    const [again] = await redis([["GET", PLANTS]]);
    return parse(again, []);
  }
  const [cfgRaw, years] = await redis([["GET", "solar:cfg"], ["SMEMBERS", "solar:years"]]);
  const ys = (years || []).map(Number).filter(validYear);
  const list = [];
  if (cfgRaw || ys.length) {
    const cfg = parse(cfgRaw, {});
    const p = { id: newId(), name: (cfg.name && cfg.name !== "태양광 발전소" ? cfg.name : "발전소 1"), capKw: Number(cfg.capKw) || 0, recWeight: 1.2, color: COLORS[0] };
    for (const y of ys) {
      const [flat] = await redis([["HGETALL", `solar:y:${y}`]]);
      if (flat && flat.length) await redis([["HSET", yKey(p.id, y), ...flat], ["SADD", ysKey(p.id), String(y)]]);
    }
    list.push(p);
  }
  await redis([["SET", PLANTS, JSON.stringify(list)], ["DEL", "solar:migrating"]]);
  return list;
}

export async function getMonths(id, year) {
  const [flat] = await redis([["HGETALL", yKey(id, year)]]);
  const months = {};
  for (let i = 0; i + 1 < (flat || []).length; i += 2) months[flat[i]] = parse(flat[i + 1], null);
  return months;
}

export async function getYears(id) {
  const [ys] = await redis([["SMEMBERS", ysKey(id)]]);
  return (ys || []).map(Number).filter(validYear).sort((a, b) => a - b);
}
