// End-to-end tests: start the real Worker with `wrangler dev` (local, no Cloudflare account or
// network needed), a throwaway database, and talk to it over HTTP. This is what catches a
// wrangler/workerd update that changes behaviour. Run with `npm test`.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const wrangler = join(root, 'node_modules', '.bin', 'wrangler');
const PORT = 8799, BASE = `http://localhost:${PORT}`;
const env = { ...process.env, CI: 'true', WRANGLER_SEND_METRICS: 'false', NO_PROXY: 'localhost,127.0.0.1' };
let server, state, log = '';

before(async () => {
  state = mkdtempSync(join(tmpdir(), 'sontry-test-'));
  execFileSync(wrangler, ['d1', 'execute', 'draw-the-logo', '--local', '--persist-to', state, '--file', 'schema.sql'],
    { cwd: root, env, stdio: 'pipe' });
  // Test-only settings, passed on the command line: nothing here is a real secret.
  server = spawn(wrangler, ['dev', '--port', String(PORT), '--ip', '127.0.0.1', '--persist-to', state,
    '--var', 'IP_SALT:test-only', '--var', 'ALLOW_NO_TURNSTILE:true'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(BASE + '/config.json')).ok) return; } catch { /* not up yet */ }
    if (server.exitCode !== null) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('wrangler dev did not start:\n' + log);
});

after(() => {
  if (server) server.kill('SIGTERM');
  if (state) rmSync(state, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const post = (path, body, headers = {}) => fetch(BASE + path, {
  method: 'POST',
  headers: { Origin: BASE, 'Content-Type': 'application/json', ...headers },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});
const drawing = (dx = 0) => [[[0.2 + dx, 0.8], [0.5, 0.2], [0.8, 0.8]], [[0.3, 0.6], [0.7, 0.6]]];

// NOTE: the Worker allows 10 writes a minute per visitor, and every POST below counts.
// Keep the total at or under 10 before the rate-limit test at the end of this file.

test('pages are served with the security headers', async () => {
  for (const path of ['/', '/graveyard-orbit']) {
    const res = await fetch(BASE + path);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get('content-type'), /text\/html/);
    const csp = res.headers.get('content-security-policy');
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
    assert.match(res.headers.get('strict-transport-security'), /max-age=\d+/);
    assert.doesNotMatch(await res.text(), /<script(?![^>]*\ssrc=)/i, 'no inline scripts');
  }
});

test('page scripts and assets load', async () => {
  for (const path of ['/app.js', '/gallery.js', '/score.js', '/theme.js', '/style.css', '/config.json', '/favicon.ico']) {
    assert.equal((await fetch(BASE + path)).status, 200, path);
  }
});

test('unknown and private paths give the 404 page, not project files', async () => {
  for (const path of ['/nope', '/.dev.vars', '/.git/config', '/wrangler.jsonc', '/schema.sql', '/worker/index.js', '/package.json', '/_headers']) {
    const res = await fetch(BASE + path);
    assert.equal(res.status, 404, path);
    assert.match(res.headers.get('content-type'), /text\/html/, path);
  }
});

test('API rejects unknown routes, methods and bad page numbers', async () => {
  assert.equal((await fetch(BASE + '/api/nope')).status, 404);
  assert.equal((await fetch(BASE + "/api/drawings/1%20OR%201=1/report")).status, 404);
  for (const p of ['-1', 'abc', '1e3', '1234567', '1.5', '']) {
    const res = await fetch(BASE + '/api/archive?page=' + p);
    assert.equal(res.status, 400, 'page=' + p);
    assert.deepEqual(await res.json(), { error: 'bad_page' });
  }
});

test('writes are refused without the right origin, type and shape', async () => {
  const body = { strokes: drawing() };
  assert.equal((await post('/api/drawings', body, { Origin: 'https://evil.example' })).status, 403); // write 1
  assert.equal((await post('/api/drawings', body, { 'Content-Type': 'text/plain' })).status, 415);   // write 2
  assert.equal((await post('/api/drawings', '{not json')).status, 400);                              // write 3
  assert.equal((await post('/api/drawings', { strokes: [[[5, 'x']]] })).status, 400);               // write 4
  assert.equal((await post('/api/drawings', { strokes: [[[0.5, 0.5]]], pad: 'x'.repeat(70000) })).status, 413); // write 5
});

let firstId;
test('a drawing can be launched once, with colours cleaned up', async () => {
  const body = { strokes: drawing(), colors: ['<img onerror=x>', 3] };
  const res = await post('/api/drawings', body); // write 6
  assert.equal(res.status, 201);
  const out = await res.json();
  assert.ok(Number.isSafeInteger(out.id) && Number.isInteger(out.score) && out.t > 0);
  firstId = out.id;
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('access-control-allow-origin'), null);

  assert.equal((await post('/api/drawings', body)).status, 409); // write 7: the same drawing again
});

test('space and the graveyard orbit both list the drawing', async () => {
  for (const path of ['/api/drawings', '/api/archive', '/api/archive?page=0&junk=1']) {
    const res = await fetch(BASE + path);
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get('cache-control'), 'no-store', path);
    const out = await res.json();
    assert.equal(out.drawings.length, 1, path);
    const d = out.drawings[0];
    assert.deepEqual(Object.keys(d).sort(), ['colors', 'id', 'score', 'strokes', 't']);
    assert.equal(d.id, firstId);
    assert.deepEqual(d.strokes, drawing());
    assert.deepEqual(d.colors, [0, 3]);
    if (path === '/api/drawings') assert.equal(out.total, 1);
  }
  assert.deepEqual((await (await fetch(BASE + '/api/archive?page=5')).json()).drawings, []);
});

test('reports are counted once per visitor and need a real drawing', async () => {
  assert.equal((await post(`/api/drawings/${firstId}/report`, {})).status, 200);  // write 8
  assert.equal((await post(`/api/drawings/${firstId}/report`, {})).status, 200);  // write 9: same visitor again
  assert.equal((await post('/api/drawings/999999/report', {})).status, 404);      // write 10
  const row = JSON.parse(execFileSync(wrangler, ['d1', 'execute', 'draw-the-logo', '--local', '--persist-to', state, '--json',
    '--command', `SELECT reports, hidden, ip_hash FROM drawings WHERE id = ${Number(firstId)}`], { cwd: root, env, stdio: 'pipe' }))[0].results[0];
  assert.equal(row.reports, 1);
  assert.equal(row.hidden, 0);
  assert.match(row.ip_hash, /^[0-9a-f]{32}$/, 'only a salted hash of the address is stored');
});

test('too many writes in a minute are slowed down', async () => {
  let limited = null;
  for (let i = 0; i < 6 && !limited; i++) {
    const res = await post('/api/drawings/999999/report', {});
    if (res.status === 429) limited = res;
  }
  assert.ok(limited, 'expected a 429 after the per-minute write limit');
  assert.equal(limited.headers.get('retry-after'), '60');
  assert.deepEqual(await limited.json(), { error: 'slow_down' });
});
