import { COMMUNITY_MIN_SCORE, LIMITS, PALETTE, bounds, normalizeColors, sanitizeStrokes, score } from './score.js';

const LOGO_PATH = 'M29,2.26a4.67,4.67,0,0,0-8,0L14.42,13.53A32.21,32.21,0,0,1,32.17,40.19H27.55A27.68,27.68,0,0,0,12.09,17.47L6,28a15.92,15.92,0,0,1,9.23,12.17H4.62A.76.76,0,0,1,4,39.06l2.94-5a10.74,10.74,0,0,0-3.36-1.9l-2.91,5a4.54,4.54,0,0,0,1.69,6.24A4.66,4.66,0,0,0,4.62,44H19.15a19.4,19.4,0,0,0-8-17.31l2.31-4A23.87,23.87,0,0,1,23.76,44H36.07a35.88,35.88,0,0,0-16.41-31.8l4.67-8a.77.77,0,0,1,1.05-.27c.53.29,20.29,34.77,20.66,35.17a.76.76,0,0,1-.68,1.13H40.6q.09,1.91,0,3.81h4.78A4.59,4.59,0,0,0,50,39.43a4.49,4.49,0,0,0-.62-2.28Z';
const LOGO_W = 50, LOGO_H = 44;
const INK = '#111111';
const FONT = '"Gaegu", "Comic Sans MS", cursive, sans-serif';
const $ = (id) => document.getElementById(id);

// ---- Theme -----------------------------------------------------------------
// theme.js has already set <html data-theme> before first paint.
let dark = document.documentElement.dataset.theme === 'dark';
const lineHex = () => (dark ? '#f2f2f2' : INK);
// The first palette entry is "ink": it follows the theme so it stays visible on either background.
const brushHex = (i) => (i === 0 || !PALETTE[i] ? (dark ? '#f2f2f2' : PALETTE[0].hex) : PALETTE[i].hex);

function verdictFor(p, has) {
  if (!has) return 'Start drawing…';
  if (p >= 85) return p + '% — are you the designer?';
  if (p >= 70) return p + '% — that is unmistakably the logo.';
  if (p >= 55) return p + '% — squint and it is there.';
  if (p >= 40) return p + '% — logo-adjacent.';
  if (p >= 25) return p + '% — a shape has been drawn.';
  return p + '% — hmm. Is that a UFO?';
}

function traceStroke(ctx, st) {
  ctx.beginPath();
  ctx.moveTo(st[0][0], st[0][1]);
  if (st.length === 1) ctx.lineTo(st[0][0] + 0.0001, st[0][1]);
  for (let i = 1; i < st.length; i++) ctx.lineTo(st[i][0], st[i][1]);
}

// Each stroke is painted in its own palette colour.
function paintStrokes(ctx, strokes, colors) {
  for (let i = 0; i < strokes.length; i++) {
    ctx.strokeStyle = brushHex(colors[i]);
    traceStroke(ctx, strokes[i]);
    ctx.stroke();
  }
}

// ---- Drawing pad -----------------------------------------------------------
const pad = $('pad'), pctx = pad.getContext('2d');
const meterFill = $('meterFill'), verdict = $('verdict'), padStatus = $('padStatus');
const saveBtn = $('save'), undoBtn = $('undo'), clearBtn = $('clear');
const api = { on: false, siteKey: '', widget: null };

let strokes = [];      // [[ [x,y], ... ], ...] in 0..1 pad coordinates
let colors = [];       // palette index per stroke
let brush = 0;         // palette index in use
let current = null;
let currentScore = 0;
let releasing = false;

const totalPoints = () => strokes.reduce((n, s) => n + s.length, 0);

function drawPad() {
  pctx.clearRect(0, 0, pad.width, pad.height);
  if (!strokes.length) return;
  pctx.save();
  pctx.scale(pad.width, pad.width);
  pctx.lineWidth = 0.022; pctx.lineCap = 'round'; pctx.lineJoin = 'round';
  paintStrokes(pctx, strokes, colors);
  pctx.restore();
}

function sizePad() {
  const r = pad.getBoundingClientRect();
  if (!r.width) return; // hidden: keep the current size
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const px = Math.max(100, Math.round(r.width * dpr));
  if (pad.width !== px) pad.width = pad.height = px;
  drawPad();
}

function refresh() {
  drawPad();
  currentScore = score(strokes);
  meterFill.style.width = currentScore + '%';
  verdict.textContent = verdictFor(currentScore, strokes.length > 0);
  saveBtn.disabled = releasing || !api.on || !strokes.length || currentScore === 0;
  saveBtn.textContent = releasing ? 'Launching…' : 'Launch into space';
  undoBtn.disabled = clearBtn.disabled = releasing || !strokes.length;
}

function pos(e) {
  const r = pad.getBoundingClientRect();
  const c = (v) => Math.round(Math.min(1, Math.max(0, v)) * 1000) / 1000;
  return [c((e.clientX - r.left) / r.width), c((e.clientY - r.top) / r.height)];
}

pad.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || current || releasing) return;
  if (strokes.length >= LIMITS.maxStrokes || totalPoints() >= LIMITS.maxPoints) return;
  e.preventDefault();
  pad.setPointerCapture(e.pointerId);
  current = [pos(e)];
  strokes.push(current);
  colors.push(brush);
  if (api.on) padStatus.textContent = '';
  drawPad();
});
pad.addEventListener('pointermove', (e) => {
  if (!current) return;
  const p = pos(e), last = current[current.length - 1];
  if (Math.hypot(p[0] - last[0], p[1] - last[1]) < 0.006) return;
  if (totalPoints() >= LIMITS.maxPoints) return;
  current.push(p);
  drawPad();
});
const endStroke = () => { if (current) { current = null; refresh(); } };
pad.addEventListener('pointerup', endStroke);
pad.addEventListener('pointercancel', endStroke);

undoBtn.addEventListener('click', () => { strokes.pop(); colors.pop(); refresh(); });
clearBtn.addEventListener('click', () => { strokes = []; colors = []; refresh(); });

// Brush colour swatches. Colours are set through the DOM, not inline HTML, to stay within the CSP.
const swatches = PALETTE.map((c, i) => {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'swatch';
  b.style.background = brushHex(i);
  b.title = c.name;
  b.setAttribute('aria-label', c.name);
  b.setAttribute('aria-pressed', String(i === brush));
  b.addEventListener('click', () => {
    brush = i;
    swatches.forEach((s, j) => s.setAttribute('aria-pressed', String(j === i)));
  });
  $('palette').appendChild(b);
  return b;
});

// Peek at the reference while the button is held. The button is hidden in index.html for now.
const peek = $('peek'), peekBtn = $('peekBtn');
function drawPeek() {
  const c = peek.getContext('2d'), s = (peek.width * 0.7) / LOGO_W;
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.clearRect(0, 0, peek.width, peek.height);
  c.setTransform(s, 0, 0, s, (peek.width - LOGO_W * s) / 2, (peek.height - LOGO_H * s) / 2);
  c.fillStyle = lineHex();
  c.fill(new Path2D(LOGO_PATH));
}
drawPeek();
const setPeek = (on) => { peek.hidden = !on; peekBtn.setAttribute('aria-pressed', String(on)); };
peekBtn.addEventListener('pointerdown', () => setPeek(true));
for (const ev of ['pointerup', 'pointerleave', 'pointercancel', 'blur']) peekBtn.addEventListener(ev, () => setPeek(false));
peekBtn.addEventListener('keydown', (e) => { if (e.key === ' ' || e.key === 'Enter') setPeek(true); });
peekBtn.addEventListener('keyup', () => setPeek(false));

// ---- Tank API (same origin only) -------------------------------------------
const ERRORS = {
  rate_limited: 'You have launched a lot recently. Try again later.',
  slow_down: 'Too many requests. Wait a minute and try again.',
  tank_full_today: 'Space is full for today. Try again tomorrow.',
  human_check_failed: 'The "are you human" check failed. Try again.',
  human_check_unavailable: 'The "are you human" check is unavailable right now.',
  not_logo_enough: 'Not close enough to the logo to launch.',
  duplicate: 'That exact drawing is already out there.',
  not_configured: 'Launching is not set up on this site yet.',
};

async function call(path, options) {
  const res = await fetch(path, { credentials: 'omit', ...options });
  let body = null;
  try { body = await res.json(); } catch { /* non-JSON error page */ }
  if (!res.ok) throw new Error(ERRORS[body && body.error] || 'Something went wrong. Try again later.');
  return body;
}
const post = (path, data) => call(path, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
});

function loadTurnstile() {
  window.__onTurnstile = renderTurnstile;
  const s = document.createElement('script');
  s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=__onTurnstile';
  s.async = true;
  document.head.appendChild(s);
}

function renderTurnstile() {
  if (!window.turnstile || !api.siteKey) return;
  if (api.widget !== null) window.turnstile.remove(api.widget);
  api.widget = window.turnstile.render('#turnstile', { sitekey: api.siteKey, theme: dark ? 'dark' : 'light' });
}

function takeToken() {
  if (!api.siteKey) return ''; // local development without the bot check
  if (!window.turnstile || api.widget === null) return null;
  return window.turnstile.getResponse(api.widget) || null;
}

// A drawing only leaves the pad once the server has accepted it, so a failed release loses nothing.
async function release() {
  const clean = sanitizeStrokes(strokes);
  if (!clean || releasing || !api.on) return;
  if (currentScore < COMMUNITY_MIN_SCORE) {
    padStatus.textContent = 'It needs a ' + COMMUNITY_MIN_SCORE + '%+ match to launch.';
    return;
  }
  const token = takeToken();
  if (token === null) {
    padStatus.textContent = 'Finish the "are you human" check below, then launch again.';
    return;
  }
  const cols = normalizeColors(colors, clean.length);
  releasing = true; padStatus.textContent = ''; refresh();
  try {
    const out = await post('/api/drawings', { strokes: clean, colors: cols, token });
    const fresh = makeSwimmer({ id: out.id, strokes: clean, colors: cols, t: out.t });
    // Space holds SPACE_SIZE drawings: make room, so the new one is always among them.
    if (swimmers.length >= SPACE_SIZE) swimmers.length = SPACE_SIZE - 1;
    swimmers.unshift(fresh);
    total += 1;
    selected = fresh;
    strokes = []; colors = [];
    showStage(false); // space takes over; "Draw another" brings the pad back
    say('Launched! It is now floating in space.');
  } catch (err) {
    padStatus.textContent = err.message;
  } finally {
    releasing = false;
    if (window.turnstile && api.widget !== null) window.turnstile.reset(api.widget); // tokens are single-use
    refresh();
  }
}
saveBtn.addEventListener('click', release);

async function loadTank() {
  try {
    const out = await call('/api/drawings');
    const list = [];
    for (const d of Array.isArray(out.drawings) ? out.drawings.slice(0, SPACE_SIZE) : []) {
      // Server data is validated like any other input before it is drawn.
      const clean = d && typeof d === 'object' ? sanitizeStrokes(d.strokes) : null;
      if (clean && Number.isSafeInteger(d.id) && !reported.has(d.id) && !swimmers.some((s) => s.id === d.id)) {
        list.push(makeSwimmer({ id: d.id, strokes: clean, colors: d.colors, t: Number(d.t) || 0 }));
      }
    }
    // Anything launched while this was loading stays; the random sample fills the rest.
    swimmers = swimmers.concat(list).slice(0, SPACE_SIZE);
    total = Math.max(Number.isSafeInteger(out.total) && out.total > 0 ? out.total : 0, swimmers.length);
    updateTankUi();
  } catch (err) { say(err.message); }
}

// ---- Tank ------------------------------------------------------------------
const tank = $('tank'), tctx = tank.getContext('2d');
const tankInfo = $('tankInfo'), tankCount = $('tankCount'), reportBtn = $('report');
const SPRITE = 160;
// The tank fills the screen width, so its size follows the element, not a fixed canvas size.
// TW/TH are in CSS pixels; K scales the drawings so they suit both phones and wide screens.
let TW = 960, TH = 420, K = 1;
function sizeTank() {
  const r = tank.getBoundingClientRect();
  if (!r.width || !r.height) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  TW = r.width; TH = r.height;
  K = Math.min(1.25, Math.max(0.55, TW / 900));
  const w = Math.round(TW * dpr), h = Math.round(TH * dpr);
  if (tank.width !== w || tank.height !== h) { tank.width = w; tank.height = h; }
  tctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const reported = new Set();
const SPACE_SIZE = 30; // drawings floating at once; the rest are in the graveyard orbit
let swimmers = [], selected = null, notice = '', total = 0;

function say(text) { notice = text; updateTankUi(); }

function renderSprite(list, cols, px) {
  const c = document.createElement('canvas');
  c.width = c.height = px;
  const ctx = c.getContext('2d');
  const b = bounds(list), m = px * 0.1;
  const s = (px - m * 2) / Math.max(b.w, b.h, 0.02);
  ctx.translate((px - b.w * s) / 2 - b.x0 * s, (px - b.h * s) / 2 - b.y0 * s);
  ctx.scale(s, s);
  ctx.lineWidth = (px * 0.035) / s; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  paintStrokes(ctx, list, cols);
  return c;
}

function makeSwimmer(d) {
  const cols = normalizeColors(d.colors, d.strokes.length); // validated: palette indexes only
  const size = 70 + Math.random() * 40, a = Math.random() * Math.PI * 2, v = 0.25 + Math.random() * 0.35;
  return {
    id: d.id, strokes: d.strokes, colors: cols, t: d.t,
    score: score(d.strokes), // always computed locally, never taken from received data
    sprite: renderSprite(d.strokes, cols, SPRITE), size,
    x: size / 2 + Math.random() * Math.max(1, TW - size), y: size / 2 + Math.random() * Math.max(1, TH - size),
    vx: Math.cos(a) * v * 0.7, vy: Math.sin(a) * v * 0.7, phase: Math.random() * 10,
    spin: (Math.random() - 0.5) * 0.3, // slow tumble, radians per second
  };
}

function updateTankUi() {
  tankCount.textContent = total ? total + ' adrift' : '';
  reportBtn.hidden = !selected;
  if (notice) {
    tankInfo.textContent = notice;
  } else if (selected) {
    const when = selected.t ? new Date(selected.t).toLocaleDateString() : 'some time ago';
    tankInfo.textContent = selected.score + '% match · drawn ' + when;
  } else {
    tankInfo.textContent = api.on ? 'A random handful of everything adrift. Tap one to inspect or report it.' : '';
  }
}

// Backdrop: a few doodled stars and a ringed planet, in faint pencil-grey line work.
const stars = Array.from({ length: 70 }, () => ({
  x: Math.random(), y: Math.random(), r: 3 + Math.random() * 6, // x/y are fractions of the tank
  kind: Math.random() < 0.6 ? 'spark' : 'dot', phase: Math.random() * 6.28,
}));
function drawBackdrop(t) {
  tctx.save();
  tctx.lineWidth = 2; tctx.lineCap = 'round'; tctx.strokeStyle = dark ? '#474747' : '#c9c9c9';
  const count = Math.min(stars.length, Math.round((TW * TH) / 14000)); // keep density even at any size
  for (let i = 0; i < count; i++) {
    const s = stars[i], x = s.x * TW, y = s.y * TH;
    const r = s.r * K * (reduceMotion ? 1 : 0.8 + 0.2 * Math.sin(t * 1.5 + s.phase));
    tctx.beginPath();
    if (s.kind === 'spark') {
      tctx.moveTo(x - r, y); tctx.lineTo(x + r, y);
      tctx.moveTo(x, y - r); tctx.lineTo(x, y + r);
    } else {
      tctx.arc(x, y, r * 0.3, 0, Math.PI * 2);
    }
    tctx.stroke();
  }
  // Planet with a ring, tucked into the top-right corner.
  const px = TW - 120 * K, py = 95 * K;
  tctx.beginPath(); tctx.arc(px, py, 42 * K, 0, Math.PI * 2); tctx.stroke();
  tctx.beginPath(); tctx.ellipse(px, py, 78 * K, 16 * K, -0.35, 0.35, Math.PI * 2 - 0.9); tctx.stroke();
  // Crescent moon, bottom-left.
  tctx.beginPath(); tctx.arc(90 * K, TH - 80 * K, 30 * K, 0.6, Math.PI * 2 - 0.9); tctx.stroke();
  tctx.beginPath(); tctx.arc(104 * K, TH - 88 * K, 24 * K, 0.95, Math.PI * 2 - 1.45); tctx.stroke();
  tctx.restore();
}

function frame(ms) {
  const t = ms / 1000;
  tctx.clearRect(0, 0, TW, TH);
  drawBackdrop(t);
  if (!swimmers.length) {
    tctx.fillStyle = '#8a8a8a';
    tctx.font = '700 ' + Math.round(Math.max(18, 28 * K)) + 'px ' + FONT;
    tctx.textAlign = 'center';
    tctx.fillText(api.on ? 'Space is empty. Draw something!' : 'Space is out of reach right now.', TW / 2, TH / 2);
  }
  for (const s of swimmers) {
    const size = s.size * K, h = size / 2;
    if (!reduceMotion) { s.x += s.vx; s.y += s.vy; }
    { // keep everything inside the tank, including after the window is resized
      if (s.x < h) { s.x = h; s.vx = Math.abs(s.vx); }
      if (s.x > TW - h) { s.x = TW - h; s.vx = -Math.abs(s.vx); }
      if (s.y < h) { s.y = h; s.vy = Math.abs(s.vy); }
      if (s.y > TH - h) { s.y = TH - h; s.vy = -Math.abs(s.vy); }
    }
    const bob = reduceMotion ? 0 : Math.sin(t * 0.6 + s.phase) * 3;
    const rot = reduceMotion ? 0 : s.phase + s.spin * t;
    tctx.save();
    tctx.translate(s.x, s.y + bob);
    tctx.rotate(rot);
    if (s === selected) {
      tctx.strokeStyle = lineHex(); tctx.lineWidth = 2; tctx.setLineDash([7, 7]);
      tctx.beginPath(); tctx.arc(0, 0, size * 0.62, 0, Math.PI * 2); tctx.stroke();
    }
    tctx.drawImage(s.sprite, -h, -h, size, size);
    tctx.restore();
  }
  requestAnimationFrame(frame);
}

tank.addEventListener('click', (e) => {
  const r = tank.getBoundingClientRect();
  const x = e.clientX - r.left, y = e.clientY - r.top;
  let hit = null;
  for (const s of swimmers) if (Math.hypot(s.x - x, s.y - y) < Math.max(22, s.size * K * 0.6)) hit = s;
  selected = hit; notice = '';
  updateTankUi();
});

reportBtn.addEventListener('click', async () => {
  const s = selected;
  if (!s || !Number.isSafeInteger(s.id)) return;
  if (!window.confirm('Report this drawing as inappropriate?')) return;
  reported.add(s.id);
  swimmers = swimmers.filter((c) => c !== s);
  total = Math.max(0, total - 1);
  selected = null;
  try { await post('/api/drawings/' + s.id + '/report', {}); say('Thanks. Reported and hidden for you.'); }
  catch (err) { say(err.message); }
});

// After a drawing is released the pad is hidden so the tank is the main view.
const stage = $('stage'), drawMore = $('drawMore');
function showStage(on) {
  stage.hidden = !on;
  drawMore.hidden = on;
  if (on) { padStatus.textContent = ''; sizePad(); } // the canvas has no size while hidden
  sizeTank();
  window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
}
drawMore.addEventListener('click', () => showStage(true));

// Dark mode toggle. Canvases hold pixels, not CSS, so everything drawn is repainted in the new ink.
const themeToggle = $('themeToggle');
function applyTheme(next, save) {
  dark = next;
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  if (save) { try { localStorage.setItem('theme', dark ? 'dark' : 'light'); } catch { /* storage blocked */ } }
  themeToggle.textContent = dark ? 'Lights on' : 'Lights off';
  themeToggle.setAttribute('aria-pressed', String(dark));
  themeToggle.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
  swatches[0].style.background = brushHex(0);
  for (const s of swimmers) s.sprite = renderSprite(s.strokes, s.colors, SPRITE);
  drawPeek(); drawPad();
  renderTurnstile();
}
themeToggle.addEventListener('click', () => applyTheme(!dark, true));
applyTheme(dark, false);

// ---- Boot ------------------------------------------------------------------
// Earlier versions kept a private tank in this browser; that feature is gone, so clear its data.
try { localStorage.removeItem('draw-the-logo:v1'); } catch { /* storage blocked */ }

$('minScore').textContent = String(COMMUNITY_MIN_SCORE);
$('minScoreNote').hidden = COMMUNITY_MIN_SCORE <= 0;
window.addEventListener('resize', () => { sizePad(); sizeTank(); });
sizePad(); sizeTank(); refresh(); updateTankUi();
requestAnimationFrame(frame);

// The tank switches on if the site's static config file is present.
// (A static file, not an API call, so page loads cost one Worker request, not two.)
(async () => {
  try {
    const cfg = await call('/config.json');
    api.siteKey = typeof cfg.siteKey === 'string' && /^[\w-]{1,100}$/.test(cfg.siteKey) ? cfg.siteKey : '';
    api.on = cfg.community === true;
  } catch { /* no config: the tank stays closed */ }
  if (!api.on) { padStatus.textContent = 'Space is out of reach right now, so drawings cannot be launched.'; refresh(); return; }
  if (api.siteKey) loadTurnstile();
  refresh(); updateTankUi();
  loadTank();
})();
