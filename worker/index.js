// Community tank API. Static files are served by Cloudflare directly; only /api/* reaches this code.
import { sanitizeStrokes, score } from '../public/score.js';

const MIN_SCORE = 50;            // must look like the logo to be published
const MAX_BODY = 64 * 1024;      // bytes
const PER_HOUR = 6;              // submissions per visitor
const PER_DAY = 20;
const GLOBAL_PER_DAY = 3000;     // whole-site ceiling, protects the database quota
const REPORTS_PER_DAY = 20;      // reports per visitor
const REPORTS_TO_HIDE = 3;       // distinct reporters before a drawing is hidden
const LIST_SIZE = 60;
const HOUR = 3600e3, DAY = 24 * HOUR;

const json = (body, status = 200, extra = {}) => new Response(JSON.stringify(body), {
  status,
  headers: {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extra,
  },
});
const fail = (status, error) => json({ error }, status);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return fail(404, 'not_found');
    try {
      return await route(request, env, url);
    } catch (err) {
      console.error(err);
      return fail(500, 'server_error'); // never leak internals
    }
  },
};

async function route(request, env, url) {
  const { pathname } = url, method = request.method;

  if (pathname === '/api/config' && method === 'GET') {
    return json({ siteKey: env.TURNSTILE_SITE_KEY || '', minScore: MIN_SCORE },
      200, { 'Cache-Control': 'public, max-age=300' });
  }
  if (pathname === '/api/drawings' && method === 'GET') return list(env, url);
  if (pathname === '/api/drawings' && method === 'POST') return submit(request, env, url);
  const m = /^\/api\/drawings\/(\d{1,12})\/report$/.exec(pathname);
  if (m && method === 'POST') return report(request, env, url, Number(m[1]));
  return fail(404, 'not_found');
}

async function list(env, url) {
  const order = url.searchParams.get('sort') === 'top' ? 'score DESC, t DESC' : 't DESC';
  const { results } = await env.DB
    .prepare(`SELECT id, strokes, score, t FROM drawings WHERE hidden = 0 ORDER BY ${order} LIMIT ?1`)
    .bind(LIST_SIZE).all();
  const drawings = results.map((r) => ({ id: r.id, strokes: JSON.parse(r.strokes), score: r.score, t: r.t }));
  return json({ drawings }, 200, { 'Cache-Control': 'public, max-age=20' });
}

async function submit(request, env, url) {
  const guard = await guardWrite(request, env, url);
  if (guard.response) return guard.response;
  const { body, ipHash } = guard;

  const strokes = sanitizeStrokes(body.strokes);
  if (!strokes) return fail(400, 'invalid_drawing');

  const now = Date.now();
  const mine = await env.DB
    .prepare('SELECT COALESCE(SUM(t > ?1), 0) AS h, COUNT(*) AS d FROM drawings WHERE ip_hash = ?2 AND t > ?3')
    .bind(now - HOUR, ipHash, now - DAY).first();
  if (mine.h >= PER_HOUR || mine.d >= PER_DAY) return fail(429, 'rate_limited');
  const all = await env.DB.prepare('SELECT COUNT(*) AS n FROM drawings WHERE t > ?1').bind(now - DAY).first();
  if (all.n >= GLOBAL_PER_DAY) return fail(429, 'tank_full_today');

  const human = await verifyHuman(request, env, url, body.token);
  if (human !== true) return human;

  // Never trust the client's score: recompute it here.
  const points = score(strokes);
  if (points < MIN_SCORE) return fail(422, 'not_logo_enough');

  const text = JSON.stringify(strokes);
  const digest = await sha256Hex(text);
  const res = await env.DB
    .prepare('INSERT OR IGNORE INTO drawings (strokes, score, t, ip_hash, digest) VALUES (?1, ?2, ?3, ?4, ?5)')
    .bind(text, points, now, ipHash, digest).run();
  if (!res.meta.changes) return fail(409, 'duplicate');

  // Forget who drew what after a week (only kept that long for rate limiting).
  if (Math.random() < 0.05) {
    await env.DB.prepare('UPDATE drawings SET ip_hash = NULL WHERE ip_hash IS NOT NULL AND t < ?1').bind(now - 7 * DAY).run();
    await env.DB.prepare('DELETE FROM reports WHERE t < ?1').bind(now - 30 * DAY).run();
  }
  return json({ id: res.meta.last_row_id, score: points, t: now }, 201);
}

async function report(request, env, url, id) {
  const guard = await guardWrite(request, env, url);
  if (guard.response) return guard.response;
  const { ipHash } = guard;
  const now = Date.now();

  const mine = await env.DB.prepare('SELECT COUNT(*) AS n FROM reports WHERE ip_hash = ?1 AND t > ?2')
    .bind(ipHash, now - DAY).first();
  if (mine.n >= REPORTS_PER_DAY) return fail(429, 'rate_limited');

  const exists = await env.DB.prepare('SELECT 1 AS ok FROM drawings WHERE id = ?1').bind(id).first();
  if (!exists) return fail(404, 'not_found');

  const ins = await env.DB.prepare('INSERT OR IGNORE INTO reports (drawing_id, ip_hash, t) VALUES (?1, ?2, ?3)')
    .bind(id, ipHash, now).run();
  if (ins.meta.changes) {
    await env.DB
      .prepare('UPDATE drawings SET reports = reports + 1, hidden = CASE WHEN reports + 1 >= ?2 THEN 1 ELSE hidden END WHERE id = ?1')
      .bind(id, REPORTS_TO_HIDE).run();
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
  return { body, ipHash: await hmacHex(env.IP_SALT, ip) };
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
    if (env.ALLOW_NO_TURNSTILE === 'true') return true; // local development only
    console.error('TURNSTILE_SECRET is not set');
    return fail(503, 'not_configured');
  }
  if (typeof token !== 'string' || token.length < 10 || token.length > 2048) return fail(403, 'human_check_failed');
  const form = new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: token });
  const ip = request.headers.get('CF-Connecting-IP');
  if (ip) form.set('remoteip', ip);
  const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: form });
  if (!res.ok) return fail(503, 'human_check_unavailable');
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
