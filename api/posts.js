// 요즘 나의 관심사: 관심사별 글 (AI와 새로운 기술 / 골프와 일상 / 여행과 경험 / 생각과 기록)
// - 누구나: 공개 글 목록과 글 읽기
// - 관리자(ADMIN_PASSWORD): 글 쓰기·고치기·지우기, 비공개 글 보기
// - 글은 Redis 해시 posts:items 에 저장해요 (id → 글 JSON). 사진은 Vercel Blob의 posts/ 아래에 있어요.
//
// GET  /api/posts?summary=1        관심사별 공개 글 수와 최근 글 제목 (소개 페이지 카드용)
// GET  /api/posts?c=golf           그 관심사의 공개 글 목록 (최신 날짜 먼저)
// GET  /api/posts?id=<id>          공개 글 하나
// POST /api/posts { pw, action:"list", c }        관리자: 비공개 포함 목록
// POST /api/posts { pw, action:"save", post }     관리자: 새 글 또는 고치기 (post.id 있으면 고치기)
// POST /api/posts { pw, action:"del", id }        관리자: 글과 그 사진 지우기
import { del } from "@vercel/blob";
import { isAdmin, adminConfigured, json } from "./_auth.js";
import { redis, redisReady } from "./_redis.js";
import { tooManyFails, noteFail, LOCKED_MSG } from "./_guard.js";
import { POST_IMG_RE } from "./_paths.js";

const CATS = ["ai", "golf", "travel", "think"]; // interests.js 의 관심사와 같아야 해요
const KEY = "posts:items";
const MAX_IMAGES = 12;

class Bad extends Error {}
const text = (v, max) => String(v ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim().slice(0, max);
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (x) => "abcdefghijklmnopqrstuvwxyz0123456789"[x % 36]).join("");
const validId = (id) => typeof id === "string" && /^[a-z0-9]{12}$/.test(id);

// 우리 저장소의 posts/ 사진 주소만 받아요
function imgOk(u) {
  try {
    const x = new URL(u);
    return x.protocol === "https:" && x.hostname.endsWith(".public.blob.vercel-storage.com") && POST_IMG_RE.test(x.pathname.slice(1));
  } catch { return false; }
}

async function all() {
  const [flat] = await redis([["HGETALL", KEY]]);
  const out = [];
  for (let i = 1; i < (flat || []).length; i += 2) { try { out.push(JSON.parse(flat[i])); } catch {} }
  return out.sort((a, b) => (a.date === b.date ? b.created - a.created : a.date < b.date ? 1 : -1));
}
// 목록에는 본문을 줄여서 보내요
const brief = (p) => ({ id: p.id, cat: p.cat, title: p.title, date: p.date, excerpt: p.body.slice(0, 140), cover: p.images[0] || null, photos: p.images.length, public: p.public });

export async function GET(request) {
  if (!redisReady()) return json({ error: "저장소가 연결되지 않았어요." }, 503);
  const q = new URL(request.url).searchParams;
  try {
    const pub = (await all()).filter((p) => p.public);
    if (q.has("summary")) {
      const s = {};
      for (const c of CATS) { const l = pub.filter((p) => p.cat === c); s[c] = { count: l.length, latest: l[0] ? { id: l[0].id, title: l[0].title, date: l[0].date } : null }; }
      return json({ summary: s });
    }
    if (q.has("id")) {
      const p = pub.find((x) => x.id === q.get("id"));
      return p ? json({ post: p }) : json({ error: "글을 찾지 못했어요." }, 404);
    }
    const c = q.get("c");
    if (!CATS.includes(c)) return json({ error: "관심사를 찾지 못했어요." }, 400);
    return json({ posts: pub.filter((p) => p.cat === c).map(brief) });
  } catch {
    return json({ error: "글을 불러오지 못했어요." }, 500);
  }
}

export async function POST(request) {
  if (!redisReady()) return json({ error: "저장소가 연결되지 않았어요." }, 503);
  if (!adminConfigured()) return json({ error: "관리자 비밀번호가 아직 설정되지 않았어요." }, 503);
  if (await tooManyFails(request)) return json({ error: LOCKED_MSG }, 429);
  let b = {};
  try { b = await request.json(); } catch {}
  if (!isAdmin(b.pw)) { await noteFail(request); return json({ error: "비밀번호가 맞지 않아요." }, 401); }
  try {
    if (b.action === "list") {
      if (!CATS.includes(b.c)) throw new Bad("관심사를 찾지 못했어요.");
      return json({ posts: (await all()).filter((p) => p.cat === b.c) }); // 관리자는 본문 전체 + 비공개 포함
    }
    if (b.action === "save") {
      const p = b.post || {};
      if (!CATS.includes(p.cat)) throw new Bad("관심사를 골라 주세요.");
      const title = text(p.title, 80);
      if (!title) throw new Bad("제목을 넣어 주세요.");
      const date = /^\d{4}-\d{2}-\d{2}$/.test(p.date || "") ? p.date : new Date().toISOString().slice(0, 10);
      const images = (Array.isArray(p.images) ? p.images : []).filter(imgOk).slice(0, MAX_IMAGES);
      let old = null;
      if (p.id) {
        if (!validId(p.id)) throw new Bad("글을 찾지 못했어요.");
        const [raw] = await redis([["HGET", KEY, p.id]]);
        if (!raw) throw new Bad("글을 찾지 못했어요.");
        old = JSON.parse(raw);
      }
      const now = Date.now();
      const post = {
        id: old ? old.id : newId(), cat: p.cat, title, date,
        body: text(p.body, 20000), images, public: p.public !== false,
        created: old ? old.created : now, updated: now,
      };
      await redis([["HSET", KEY, post.id, JSON.stringify(post)]]);
      // 고치면서 뺀 사진은 저장소에서도 지워요
      if (old) { const gone = old.images.filter((u) => !images.includes(u)); if (gone.length) { try { await del(gone); } catch {} } }
      return json({ ok: true, post });
    }
    if (b.action === "del") {
      if (!validId(b.id)) throw new Bad("글을 찾지 못했어요.");
      const [raw] = await redis([["HGET", KEY, b.id]]);
      if (!raw) throw new Bad("이미 지워졌어요.");
      const p = JSON.parse(raw);
      await redis([["HDEL", KEY, b.id]]);
      if (p.images.length) { try { await del(p.images); } catch {} }
      return json({ ok: true });
    }
    throw new Bad("잘못된 요청이에요.");
  } catch (e) {
    if (e instanceof Bad) return json({ error: e.message }, 400);
    return json({ error: "저장소와 연결하지 못했어요." }, 500);
  }
}
