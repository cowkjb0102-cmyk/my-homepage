// 미디어 라이브러리 목록 보기 / 비밀번호 확인 / 목록에 추가 / 지우기
// 목록은 Redis에 저장해서, 올리자마자 누구에게나 바로 보여요.
// (Redis가 없을 때만 저장소를 직접 훑어서 목록을 만들어요.)
import { list, del } from "@vercel/blob";
import { isAdmin, adminConfigured, canView, json } from "./_auth.js";
import { tooManyFails, noteFail, LOCKED_MSG } from "./_guard.js";
import { MEDIA_RE, THUMB_RE, archiveOk } from "./_paths.js";
import { redis, redisReady } from "./_redis.js";

const KEY = "media:items"; // 해시: id → 항목 JSON
const READY = "media:indexed"; // 저장소에서 한 번 목록을 옮겨 왔는지 표시

async function listAll(prefix) {
  const out = [];
  let cursor;
  do {
    const r = await list({ prefix, cursor, limit: 1000 });
    out.push(...r.blobs);
    cursor = r.hasMore ? r.cursor : undefined;
  } while (cursor);
  return out;
}

function itemFrom(pathname, url, size, thumb) {
  const m = MEDIA_RE.exec(pathname);
  if (!m || (m[4] === "f" && !archiveOk(pathname))) return null;
  const [, d, t, id, kind] = m;
  return {
    id,
    taken: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}T${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4)}`,
    type: kind[0] === "v" ? "video" : kind[0] === "a" ? "audio" : kind === "f" ? "file" : "photo",
    duration: kind.length > 1 ? Number(kind.slice(1)) : null,
    url,
    thumb: thumb || null,
    size: Number(size) || 0,
  };
}

// 저장소(Blob)를 직접 훑어 목록 만들기
async function scanBlob() {
  const [media, thumbs] = await Promise.all([listAll("media/"), listAll("thumbs/")]);
  const thumbById = new Map();
  for (const b of thumbs) {
    const m = THUMB_RE.exec(b.pathname);
    if (m) thumbById.set(m[3], b.url);
  }
  const items = [];
  for (const b of media) {
    const m = MEDIA_RE.exec(b.pathname);
    const it = m && itemFrom(b.pathname, b.url, b.size, thumbById.get(m[3]));
    if (it) items.push(it);
  }
  return items;
}

async function rebuildIndex() {
  const items = await scanBlob();
  const cmds = [["DEL", KEY]];
  if (items.length) cmds.push(["HSET", KEY, ...items.flatMap((it) => [it.id, JSON.stringify(it)])]);
  cmds.push(["SET", READY, "1"]);
  await redis(cmds);
  return items;
}

async function readIndex() {
  const [ready, flat] = await redis([["GET", READY], ["HGETALL", KEY]]);
  if (!ready) return rebuildIndex();
  const items = [];
  for (let i = 1; i < (flat || []).length; i += 2) {
    try { items.push(JSON.parse(flat[i])); } catch {}
  }
  return items;
}

const newestFirst = (a, b) => (a.taken < b.taken ? 1 : a.taken > b.taken ? -1 : 0);

// 저장소 주소가 우리 저장소의 그 파일이 맞는지 확인
function blobUrlOk(url, pathname) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && u.hostname.endsWith(".public.blob.vercel-storage.com") && u.pathname === "/" + pathname;
  } catch { return false; }
}

// 배경음악 정하는 방식 (mode)
//   "set"  관리자가 고른 곡
//   "auto" 따로 고르지 않음 → 라이브러리의 가장 최근 음악 (고른 곡을 지운 경우도 여기로)
//   "off"  배경음악 끔
const BGM = "media:bgm";
// 재생 방식: "list" 라이브러리 음악을 차례대로(기본), "one" 한 곡만 반복
const BGM_PLAY = "media:bgmplay";
async function currentBgm() {
  if (!redisReady()) return { item: null, mode: "auto" };
  const [id] = await redis([["GET", BGM]]);
  if (id === "off") return { item: null, mode: "off" };
  if (id) {
    const [raw] = await redis([["HGET", KEY, id]]);
    if (raw) { try { return { item: JSON.parse(raw), mode: "set" }; } catch {} }
  }
  const audio = (await readIndex()).filter((i) => i.type === "audio").sort(newestFirst);
  return { item: audio[0] || null, mode: "auto" };
}

// GET: 찍은 날짜순(최신 먼저) 목록
//      ?bgm=1 이면 배경음악 정보 { bgm:{id,url,name}|null (시작 곡), mode:"set"|"auto"|"off", play:"list"|"one",
//                                 list:[{id,url,name}] (라이브러리 순서 = 최근 날짜 먼저) }
export async function GET(request) {
  if (new URL(request.url).searchParams.has("bgm")) {
    try {
      const { item: b, mode } = await currentBgm();
      const [play] = redisReady() ? await redis([["GET", BGM_PLAY]]) : [null];
      const list = mode === "off" || !redisReady() ? []
        : (await readIndex()).filter((i) => i.type === "audio").sort(newestFirst).map((i) => ({ id: i.id, url: i.url, name: i.name || "음악" }));
      return json({ bgm: b ? { id: b.id, url: b.url, name: b.name || "배경음악" } : null, mode, play: play === "one" ? "one" : "list", list });
    } catch {
      return json({ bgm: null, mode: "auto", play: "list", list: [] });
    }
  }
  const vpw = request.headers.get("x-view-password");
  if (!canView(vpw)) {
    if (vpw) {
      if (await tooManyFails(request)) return json({ error: LOCKED_MSG }, 429);
      await noteFail(request);
    }
    return json({ locked: true, error: "보기 비밀번호가 필요해요." }, 401);
  }
  try {
    const items = redisReady() ? await readIndex() : await scanBlob();
    items.sort(newestFirst);
    // 기타(압축 파일)는 관리자만 받을 수 있어요: 목록에는 파일 주소를 빼고 보내요
    const out = items.map((it) => it.type === "file"
      ? { ...it, url: null, ext: (/\.([a-z0-9]{1,5})$/.exec(it.url || "") || [])[1] || "zip" }
      : it);
    return json({ items: out, viewLock: !!process.env.VIEW_PASSWORD });
  } catch {
    return json({ error: "목록을 불러오지 못했어요." }, 500);
  }
}

// POST: { pw } 비밀번호 확인
//       { pw, action:"add", media:{pathname,url,size}, thumb:{pathname,url}|null } 올린 파일을 목록에 추가
//       { pw, action:"rebuild" } 저장소를 다시 훑어 목록 새로 만들기
//       { pw, action:"bgm", id } 배경음악 정하기 (id:"off" 끄기, id:"auto" 가장 최근 음악 자동)
//       { pw, action:"bgmplay", play:"list"|"one" } 재생 방식 정하기
export async function POST(request) {
  let body = {};
  try { body = await request.json(); } catch {}
  if (!adminConfigured()) return json({ ok: false, error: "관리자 비밀번호가 아직 설정되지 않았어요." }, 503);
  if (await tooManyFails(request)) return json({ ok: false, error: LOCKED_MSG }, 429);
  if (!isAdmin(body.pw)) { await noteFail(request); return json({ ok: false, error: "비밀번호가 맞지 않아요." }, 401); }
  if (!body.action) return json({ ok: true });
  if (!redisReady()) return json({ ok: true, skipped: true });

  try {
    if (body.action === "bgmplay") {
      const play = body.play === "one" ? "one" : "list";
      await redis([["SET", BGM_PLAY, play]]);
      return json({ ok: true, play });
    }
    if (body.action === "bgm") {
      const id = String(body.id || "");
      if (id === "off") { await redis([["SET", BGM, "off"]]); return json({ ok: true, bgm: null, mode: "off" }); }
      if (id === "auto") { await redis([["DEL", BGM]]); return json({ ok: true, mode: "auto" }); }
      if (!/^[a-z0-9]{12}$/.test(id)) return json({ error: "잘못된 요청이에요." }, 400);
      const [raw] = await redis([["HGET", KEY, id]]);
      const it = raw && JSON.parse(raw);
      if (!it || it.type !== "audio") return json({ error: "음악 파일만 배경음악으로 정할 수 있어요." }, 400);
      await redis([["SET", BGM, id]]);
      return json({ ok: true, bgm: { id, name: it.name || "배경음악" }, mode: "set" });
    }
    if (body.action === "fileurl") {
      // 관리자에게만 압축 파일 받는 주소를 알려줘요
      if (!/^[a-z0-9]{12}$/.test(String(body.id || ""))) return json({ error: "잘못된 요청이에요." }, 400);
      const [raw] = await redis([["HGET", KEY, body.id]]);
      const it = raw && JSON.parse(raw);
      if (!it || it.type !== "file") return json({ error: "파일을 찾지 못했어요." }, 404);
      return json({ ok: true, url: it.url });
    }
    if (body.action === "rebuild") {
      const items = await rebuildIndex();
      return json({ ok: true, count: items.length });
    }
    if (body.action === "add") {
      const m = body.media || {}, t = body.thumb || null;
      if (!MEDIA_RE.test(m.pathname || "") || !blobUrlOk(m.url, m.pathname)) return json({ error: "잘못된 요청이에요." }, 400);
      let thumb = null;
      if (t && THUMB_RE.test(t.pathname || "") && blobUrlOk(t.url, t.pathname)) thumb = t.url;
      const it = itemFrom(m.pathname, m.url, m.size, thumb);
      if (!it) return json({ error: "잘못된 요청이에요." }, 400);
      if (thumb && !t.pathname.includes(`_${it.id}.`)) it.thumb = null;
      // 원래 파일 이름 (음악 제목 표시용). 확장자 빼고, 이상한 글자 없이 100자까지만
      const name = String(body.name || "").replace(/\.[a-z0-9]{1,5}$/i, "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 100);
      if (name) it.name = name;
      await redis([["HSET", KEY, it.id, JSON.stringify(it)]]);
      return json({ ok: true, item: it });
    }
    return json({ error: "잘못된 요청이에요." }, 400);
  } catch {
    return json({ error: "목록에 넣지 못했어요." }, 500);
  }
}

// DELETE: { pw, id } 해당 사진/동영상과 미리보기 함께 지우기
export async function DELETE(request) {
  let body = {};
  try { body = await request.json(); } catch {}
  if (await tooManyFails(request)) return json({ error: LOCKED_MSG }, 429);
  if (!isAdmin(body.pw)) { await noteFail(request); return json({ error: "비밀번호가 맞지 않아요." }, 401); }
  if (!/^[a-z0-9]{12}$/.test(body.id || "")) return json({ error: "잘못된 요청이에요." }, 400);
  try {
    let urls = [];
    if (redisReady()) {
      const [raw] = await redis([["HGET", KEY, body.id]]);
      if (raw) { const it = JSON.parse(raw); urls = [it.url, it.thumb].filter(Boolean); }
    }
    if (!urls.length) {
      const [media, thumbs] = await Promise.all([listAll("media/"), listAll("thumbs/")]);
      urls = [...media, ...thumbs].filter((b) => b.pathname.includes(`_${body.id}`)).map((b) => b.url);
    }
    if (urls.length) await del(urls);
    if (redisReady()) await redis([["HDEL", KEY, body.id]]);
    if (!urls.length) return json({ error: "이미 지워졌어요." }, 404);
    return json({ ok: true, deleted: urls.length });
  } catch {
    return json({ error: "지우지 못했어요." }, 500);
  }
}
