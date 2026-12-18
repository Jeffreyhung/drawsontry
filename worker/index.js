// Community tank API. Static files are served by Cloudflare directly; only /api/* reaches this code.
import { COMMUNITY_MIN_SCORE as MIN_SCORE, normalizeColors, sanitizeStrokes, score } from '../public/score.js';

const MAX_BODY = 64 * 1024;      // bytes
const PER_HOUR = 6;              // submissions per visitor
const PER_DAY = 20;
const GLOBAL_PER_DAY = 500;      // whole-site ceiling, protects the database quota
const MAX_STORED = 20000;        // oldest drawings beyond this are deleted (bounds storage)
const LIST_CACHE_SECONDS = 30;   // community list is served from the edge cache
const REPORTS_PER_DAY = 20;      // reports per visitor
const GLOBAL_REPORTS_PER_DAY = 1000; // whole-site ceiling on reports
const REPORTS_TO_HIDE = 3;       // distinct reporters before a drawing is hidden
const LIST_SIZE = 30;    // drawings shown in space at once
const SAMPLE_PICKS = 45; // random ids tried per sample (must stay under D1's 100 bound values)
const ARCHIVE_PAGE = 48;         // drawings per graveyard-orbit page
const ARCHIVE_CACHE_SECONDS = 120; // older pages rarely change, so the edge keeps them longer
const HOUR = 3600e3, DAY = 24 * HOUR;

const HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
};
const json = (body, status = 200, extra = {}) =>
  new Response(JSON.stringify(body), { status, headers: { ...HEADERS, ...extra } });
const fail = (status, error) => json({ error }, status);

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return fail(404, 'not_found');
    try {
      return await route(request, env, url, ctx);
    } catch (err) {
      console.error(err);
      return fail(500, 'server_error'); // never leak internals
    }
  },
};

async function route(request, env, url, ctx) {
  const { pathname } = url, method = request.method;

  // First line of defence: a per-visitor limiter that needs no database work.
  // Limits are in wrangler.jsonc (reads per minute, writes per minute).
  const limiter = method === 'GET' ? env.READ_LIMITER : env.WRITE_LIMITER;
  if (!limiter) console.error('rate limiter binding is missing; check ratelimits in wrangler.jsonc');
  if (limiter) {
    const { success } = await limiter.limit({ key: visitorKey(request.headers.get('CF-Connecting-IP') || '0.0.0.0') });
    if (!success) return json({ error: 'slow_down' }, 429, { 'Retry-After': '60' });
  }
  if (pathname === '/api/drawings' && method === 'GET') return list(env, url, ctx);
  if (pathname === '/api/archive' && method === 'GET') return archive(env, url, ctx);
  if (pathname === '/api/drawings' && method === 'POST') return submit(request, env, url);
  const m = /^\/api\/drawings\/(\d{1,12})\/report$/.exec(pathname);
  if (m && method === 'POST') return report(request, env, url, Number(m[1]));
  return fail(404, 'not_found');
}

async function list(env, url, ctx) {
  // A random handful of everything adrift, plus the total. The cache key is fixed, so junk query
  // strings cannot bypass the cache; everyone shares one sample until it expires.
  const cacheKey = new Request(url.origin + '/api/drawings');
  const cached = await caches.default.match(cacheKey);
  let body;
  if (cached) {
    body = await cached.text();
  } else {
    // Cheap on purpose: no full-table scan. Ids are handed out in order and old rows are pruned
    // from the bottom, so the id range minus the hidden rows is the number adrift (rows deleted
    // by hand in the middle of the range would be over-counted until they age out).
    const span = await env.DB.prepare(
      'SELECT (SELECT MIN(id) FROM drawings) AS lo, (SELECT MAX(id) FROM drawings) AS hi, ' +
      '(SELECT COUNT(*) FROM drawings WHERE hidden = 1) AS hidden').first();
    let drawings = [], total = 0;
    if (span && span.hi) {
      const lo = span.lo, size = span.hi - lo + 1;
      total = Math.max(0, size - span.hidden);
      // Pick more ids than needed, since some may be hidden or missing; each is a primary-key lookup.
      const ids = new Set();
      if (size <= SAMPLE_PICKS) for (let id = lo; id <= span.hi; id++) ids.add(id);
      else while (ids.size < SAMPLE_PICKS) ids.add(lo + Math.floor(Math.random() * size));
      const picks = [...ids];
      const { results } = await env.DB
        .prepare(`SELECT id, strokes, score, t FROM drawings WHERE hidden = 0 AND id IN (${picks.map(() => '?').join(',')})`)
        .bind(...picks).all();
      drawings = results.map(parseRow).filter(Boolean);
      for (let i = drawings.length - 1; i > 0; i--) { // shuffle, then keep LIST_SIZE
        const j = Math.floor(Math.random() * (i + 1));
        [drawings[i], drawings[j]] = [drawings[j], drawings[i]];
      }
      drawings = drawings.slice(0, LIST_SIZE);
    }
    body = JSON.stringify({ total, drawings });
    // Only the edge keeps a copy, for LIST_CACHE_SECONDS, to spare the database.
    ctx.waitUntil(caches.default.put(cacheKey, new Response(body, {
      headers: { 'Content-Type': HEADERS['Content-Type'], 'Cache-Control': `public, max-age=${LIST_CACHE_SECONDS}` },
    })));
  }
  // Browsers are told not to cache: otherwise Cloudflare's default browser cache setting stretches
  // this to hours, and new or reported drawings would not show up or disappear for that long.
  return new Response(body, { headers: HEADERS });
}

// Turns a stored row into what the page receives, or null if the row is damaged
// (one bad row must not take a whole list down).
function parseRow(r) {
  try {
    // Rows saved before brush colours existed hold a bare array of strokes.
    const v = JSON.parse(r.strokes), strokes = sanitizeStrokes(Array.isArray(v) ? v : v.s);
    if (!strokes) return null;
    return { id: r.id, strokes, colors: normalizeColors(v.c, strokes.length), score: r.score, t: r.t };
  } catch { return null; }
}

// Graveyard orbit: every visible drawing, in fixed pages. Page N always covers ids
// N*ARCHIVE_PAGE+1 .. (N+1)*ARCHIVE_PAGE, so there is a small, fixed set of cache keys and a
// request can never read more than one page of rows, whatever the query string says.
async function archive(env, url, ctx) {
  const raw = url.searchParams.get('page'), latest = raw === null;
  if (!latest && !/^\d{1,6}$/.test(raw)) return fail(400, 'bad_page');
  const cacheKey = new Request(url.origin + '/api/archive?page=' + (latest ? 'latest' : Number(raw)));
  const cached = await caches.default.match(cacheKey);
  let body;
  if (cached) {
    body = await cached.text();
  } else {
    let page = Number(raw), firstPage, lastPage;
    if (latest) {
      const span = await env.DB.prepare('SELECT MIN(id) AS lo, MAX(id) AS hi FROM drawings').first();
      firstPage = span.lo ? Math.floor((span.lo - 1) / ARCHIVE_PAGE) : 0;
      lastPage = span.hi ? Math.floor((span.hi - 1) / ARCHIVE_PAGE) : 0;
      page = lastPage;
    }
    const { results } = await env.DB
      .prepare('SELECT id, strokes, score, t FROM drawings WHERE id > ?1 AND id <= ?2 AND hidden = 0 ORDER BY id DESC')
      .bind(page * ARCHIVE_PAGE, (page + 1) * ARCHIVE_PAGE).all();
    body = JSON.stringify({ page, firstPage, lastPage, drawings: results.map(parseRow).filter(Boolean) });
    const ttl = latest ? LIST_CACHE_SECONDS : ARCHIVE_CACHE_SECONDS;
    ctx.waitUntil(caches.default.put(cacheKey, new Response(body, {
      headers: { 'Content-Type': HEADERS['Content-Type'], 'Cache-Control': `public, max-age=${ttl}` },
    })));
  }
  return new Response(body, { headers: HEADERS });
}

async function submit(request, env, url) {
  const guard = await guardWrite(request, env, url);
  if (guard.response) return guard.response;
  const { body, ipHash } = guard;

  const strokes = sanitizeStrokes(body.strokes);
  if (!strokes) return fail(400, 'invalid_drawing');

  // Order matters: the bot check and the score cost no database work, so a flood of
  // junk requests cannot burn the database quota.
  const human = await verifyHuman(request, env, url, body.token);
  if (human !== true) return human;

  // Never trust the client's score: recompute it here.
  const points = score(strokes);
  if (points < MIN_SCORE) return fail(422, 'not_logo_enough');

  const now = Date.now(), day = new Date(now).toISOString().slice(0, 10);
  const mine = await env.DB
    .prepare('SELECT COALESCE(SUM(t > ?1), 0) AS h, COUNT(*) AS d FROM drawings WHERE ip_hash = ?2 AND t > ?3')
    .bind(now - HOUR, ipHash, now - DAY).first();
  if (mine.h >= PER_HOUR || mine.d >= PER_DAY) return fail(429, 'rate_limited');
  const today = await env.DB.prepare('SELECT n FROM daily WHERE day = ?1').bind(day).first();
  if (today && today.n >= GLOBAL_PER_DAY) return fail(429, 'tank_full_today');

  const text = JSON.stringify({ s: strokes, c: normalizeColors(body.colors, strokes.length) });
  const digest = await sha256Hex(text);
  const res = await env.DB
    .prepare('INSERT OR IGNORE INTO drawings (strokes, score, t, ip_hash, digest) VALUES (?1, ?2, ?3, ?4, ?5)')
    .bind(text, points, now, ipHash, digest).run();
  if (!res.meta.changes) return fail(409, 'duplicate');
  const id = res.meta.last_row_id;

  await env.DB.batch([
    env.DB.prepare('INSERT INTO daily (day, n) VALUES (?1, 1) ON CONFLICT (day) DO UPDATE SET n = n + 1').bind(day),
    // Storage cap: ids only ever grow, so this drops everything older than the newest MAX_STORED.
    env.DB.prepare('DELETE FROM drawings WHERE id <= ?1').bind(id - MAX_STORED),
    env.DB.prepare('DELETE FROM reports WHERE drawing_id <= ?1').bind(id - MAX_STORED),
  ]);

  // Forget who drew what after a week (only kept that long for rate limiting).
  if (Math.random() < 0.05) {
    await env.DB.batch([
      env.DB.prepare('UPDATE drawings SET ip_hash = NULL WHERE ip_hash IS NOT NULL AND t < ?1').bind(now - 7 * DAY),
      env.DB.prepare('DELETE FROM reports WHERE t < ?1').bind(now - 30 * DAY),
      env.DB.prepare('DELETE FROM daily WHERE day NOT IN (?1, ?2)').bind(day, 'reports:' + day),
    ]);
  }
  return json({ id, score: points, t: now }, 201);
}

async function report(request, env, url, id) {
  const guard = await guardWrite(request, env, url);
  if (guard.response) return guard.response;
  const { ipHash } = guard;
  const now = Date.now();

  const mine = await env.DB.prepare('SELECT COUNT(*) AS n FROM reports WHERE ip_hash = ?1 AND t > ?2')
    .bind(ipHash, now - DAY).first();
  if (mine.n >= REPORTS_PER_DAY) return fail(429, 'rate_limited');

  const day = 'reports:' + new Date(now).toISOString().slice(0, 10);
  const today = await env.DB.prepare('SELECT n FROM daily WHERE day = ?1').bind(day).first();
  if (today && today.n >= GLOBAL_REPORTS_PER_DAY) return fail(429, 'rate_limited');

  const exists = await env.DB.prepare('SELECT 1 AS ok FROM drawings WHERE id = ?1').bind(id).first();
  if (!exists) return fail(404, 'not_found');

  const ins = await env.DB.prepare('INSERT OR IGNORE INTO reports (drawing_id, ip_hash, t) VALUES (?1, ?2, ?3)')
    .bind(id, ipHash, now).run();
  if (ins.meta.changes) {
    await env.DB.batch([
      env.DB.prepare('UPDATE drawings SET reports = reports + 1, hidden = CASE WHEN reports + 1 >= ?2 THEN 1 ELSE hidden END WHERE id = ?1')
        .bind(id, REPORTS_TO_HIDE),
      env.DB.prepare('INSERT INTO daily (day, n) VALUES (?1, 1) ON CONFLICT (day) DO UPDATE SET n = n + 1').bind(day),
    ]);
  }
  return json({ ok: true });
}

// Checks shared by every write: same-origin browser request, JSON, bounded size, identifiable visitor.
async function guardWrite(request, env, url) {
  if (request.headers.get('Origin') !== url.origin) return { response: fail(403, 'bad_origin') };
  const type = (request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') return { response: fail(415, 'json_only') };
  if (!env.IP_SALT) { console.error('IP_SALT secret is not set'); return { response: fail(503, 'not_configured') }; }

  const raw = await readLimited(request, MAX_BODY);
  if (raw === null) return { response: fail(413, 'too_large') };
  let body;
  try { body = JSON.parse(raw); } catch { return { response: fail(400, 'bad_json') }; }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { response: fail(400, 'bad_json') };

  const ip = request.headers.get('CF-Connecting-IP') || '0.0.0.0';
  return { body, ipHash: await hmacHex(env.IP_SALT, visitorKey(ip)) };
}

// One IPv6 customer usually controls a whole /64, so limits are applied per /64, not per address.
function visitorKey(ip) {
  if (!ip.includes(':')) return ip;
  const [head, tail] = ip.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const groups = ip.includes('::') ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h;
  return groups.slice(0, 4).map((g) => (parseInt(g, 16) || 0).toString(16)).join(':') + '::/64';
}

async function readLimited(request, max) {
  if (Number(request.headers.get('Content-Length') || 0) > max) return null;
  if (!request.body) return '';
  const reader = request.body.getReader(), chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) { await reader.cancel(); return null; }
    chunks.push(value);
  }
  const buf = new Uint8Array(size);
  let o = 0; for (const c of chunks) { buf.set(c, o); o += c.byteLength; }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { return null; }
}

// Returns true, or an error Response. Fails closed if Turnstile is not configured.
async function verifyHuman(request, env, url, token) {
  if (!env.TURNSTILE_SECRET) {
    // Local development only: ignored on any real hostname even if the variable is set by mistake.
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    if (env.ALLOW_NO_TURNSTILE === 'true' && local) return true;
    console.error('TURNSTILE_SECRET is not set');
    return fail(503, 'not_configured');
  }
  if (typeof token !== 'string' || token.length < 10 || token.length > 2048) return fail(403, 'human_check_failed');
  const form = new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: token });
  const ip = request.headers.get('CF-Connecting-IP');
  if (ip) form.set('remoteip', ip);
  const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: form, signal: AbortSignal.timeout(5000) })
    .catch(() => null);
  if (!res || !res.ok) return fail(503, 'human_check_unavailable');
  const out = await res.json();
  if (out.success !== true || out.hostname !== url.hostname) return fail(403, 'human_check_failed');
  return true;
}

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
async function sha256Hex(text) {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}
async function hmacHex(secret, text) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(text))).slice(0, 32);
}
