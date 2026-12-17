import { COMMUNITY_MIN_SCORE, LIMITS, PALETTE, bounds, normalizeColors, sanitizeStrokes, score } from './score.js';

const LOGO_PATH = 'M29,2.26a4.67,4.67,0,0,0-8,0L14.42,13.53A32.21,32.21,0,0,1,32.17,40.19H27.55A27.68,27.68,0,0,0,12.09,17.47L6,28a15.92,15.92,0,0,1,9.23,12.17H4.62A.76.76,0,0,1,4,39.06l2.94-5a10.74,10.74,0,0,0-3.36-1.9l-2.91,5a4.54,4.54,0,0,0,1.69,6.24A4.66,4.66,0,0,0,4.62,44H19.15a19.4,19.4,0,0,0-8-17.31l2.31-4A23.87,23.87,0,0,1,23.76,44H36.07a35.88,35.88,0,0,0-16.41-31.8l4.67-8a.77.77,0,0,1,1.05-.27c.53.29,20.29,34.77,20.66,35.17a.76.76,0,0,1-.68,1.13H40.6q.09,1.91,0,3.81h4.78A4.59,4.59,0,0,0,50,39.43a4.49,4.49,0,0,0-.62-2.28Z';
const LOGO_W = 50, LOGO_H = 44;
const INK = '#1b1525';
const STORE_KEY = 'draw-the-logo:v1';
const MAX_SAVED = 40;
const $ = (id) => document.getElementById(id);

function verdictFor(p, has) {
  if (!has) return 'Start drawing…';
  if (p >= 85) return p + '% — are you the designer?';
  if (p >= 70) return p + '% — that is unmistakably the logo.';
  if (p >= 55) return p + '% — squint and it is there.';
  if (p >= 40) return p + '% — logo-adjacent.';
  if (p >= 25) return p + '% — a shape has been drawn.';
  return p + '% — hmm. Is that a fish?';
}

function traceStrokes(ctx, strokes) {
  ctx.beginPath();
  for (const st of strokes) {
    ctx.moveTo(st[0][0], st[0][1]);
    if (st.length === 1) ctx.lineTo(st[0][0] + 0.0001, st[0][1]);
    for (let i = 1; i < st.length; i++) ctx.lineTo(st[i][0], st[i][1]);
  }
}

// Each stroke is painted in its own palette colour.
function paintStrokes(ctx, strokes, colors) {
  for (let i = 0; i < strokes.length; i++) {
    ctx.strokeStyle = (PALETTE[colors[i]] || PALETTE[0]).hex;
    traceStrokes(ctx, [strokes[i]]);
    ctx.stroke();
  }
}

// ---- Drawing pad -----------------------------------------------------------
const pad = $('pad'), pctx = pad.getContext('2d');
const meterFill = $('meterFill'), verdict = $('verdict');
const saveBtn = $('save'), undoBtn = $('undo'), clearBtn = $('clear');

let strokes = [];      // [[ [x,y], ... ], ...] in 0..1 pad coordinates
let colors = [];       // palette index per stroke
let brush = 0;         // palette index in use
let current = null;
let currentScore = 0;

const totalPoints = () => strokes.reduce((n, s) => n + s.length, 0);

function drawPad() {
  pctx.clearRect(0, 0, pad.width, pad.height);
  if (!strokes.length) return;
  pctx.save();
  pctx.scale(pad.width, pad.width);
  pctx.lineWidth = 0.03; pctx.lineCap = 'round'; pctx.lineJoin = 'round';
  paintStrokes(pctx, strokes, colors);
  pctx.restore();
}

function sizePad() {
  const r = pad.getBoundingClientRect();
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
  saveBtn.disabled = !strokes.length || currentScore === 0;
  undoBtn.disabled = clearBtn.disabled = !strokes.length;
}

function pos(e) {
  const r = pad.getBoundingClientRect();
  const c = (v) => Math.round(Math.min(1, Math.max(0, v)) * 1000) / 1000;
  return [c((e.clientX - r.left) / r.width), c((e.clientY - r.top) / r.height)];
}

pad.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || current) return;
  if (strokes.length >= LIMITS.maxStrokes || totalPoints() >= LIMITS.maxPoints) return;
  e.preventDefault();
  pad.setPointerCapture(e.pointerId);
  current = [pos(e)];
  strokes.push(current);
  colors.push(brush);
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
  b.style.background = c.hex;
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

// Peek at the reference while the button is held.
const peek = $('peek'), peekBtn = $('peekBtn');
{
  const c = peek.getContext('2d'), s = (peek.width * 0.7) / LOGO_W;
  c.setTransform(s, 0, 0, s, (peek.width - LOGO_W * s) / 2, (peek.height - LOGO_H * s) / 2);
  c.fillStyle = INK;
  c.fill(new Path2D(LOGO_PATH));
}
const setPeek = (on) => { peek.hidden = !on; peekBtn.setAttribute('aria-pressed', String(on)); };
peekBtn.addEventListener('pointerdown', () => setPeek(true));
for (const ev of ['pointerup', 'pointerleave', 'pointercancel', 'blur']) peekBtn.addEventListener(ev, () => setPeek(false));
peekBtn.addEventListener('keydown', (e) => { if (e.key === ' ' || e.key === 'Enter') setPeek(true); });
peekBtn.addEventListener('keyup', () => setPeek(false));

// ---- Local storage ("Mine") ------------------------------------------------
// Everything read back is validated: localStorage is not a trusted source.
function loadMine() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE_KEY) || '[]');
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (const d of raw.slice(0, MAX_SAVED)) {
      const clean = d && typeof d === 'object' ? sanitizeStrokes(d.strokes) : null;
      if (clean) out.push({ strokes: clean, colors: d.colors, t: Number.isFinite(Number(d.t)) ? Number(d.t) : 0, shared: d.shared === true });
    }
    return out;
  } catch { return []; }
}
function persist() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(mine.map((s) => ({ strokes: s.strokes, colors: s.colors, t: s.t, shared: s.shared }))));
  } catch { /* storage full or blocked: drawings just won't persist */ }
}

// ---- Community API (same origin only) --------------------------------------
const api = { on: false, siteKey: '', minScore: COMMUNITY_MIN_SCORE, widget: null };
const ERRORS = {
  rate_limited: 'You have shared a lot recently. Try again later.',
  slow_down: 'Too many requests. Wait a minute and try again.',
  tank_full_today: 'The community tank is full for today. Try again tomorrow.',
  human_check_failed: 'The "are you human" check failed. Try again.',
  human_check_unavailable: 'The "are you human" check is unavailable right now.',
  not_logo_enough: 'Not close enough to the logo for the community tank.',
  duplicate: 'That exact drawing is already in the community tank.',
  not_configured: 'Sharing is not set up on this site yet.',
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
  window.__onTurnstile = () => {
    api.widget = window.turnstile.render('#turnstile', { sitekey: api.siteKey, theme: 'light' });
  };
  const s = document.createElement('script');
  s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=__onTurnstile';
  s.async = true;
  document.head.appendChild(s);
}

function takeToken() {
  if (!api.siteKey) return ''; // local development without the bot check
  if (!window.turnstile || api.widget === null) return null;
  const token = window.turnstile.getResponse(api.widget);
  return token || null;
}

async function shareSwimmer(s) {
  if (!api.on || s.shared || s.sharing) return;
  if (s.score < api.minScore) { say('Saved to Mine. It needs ' + api.minScore + '%+ to join the community tank.'); return; }
  const token = takeToken();
  if (token === null) { say('Saved to Mine. Finish the "are you human" check above, then press Share.'); return; }
  s.sharing = true; updateTankUi();
  try {
    const out = await post('/api/drawings', { strokes: s.strokes, colors: s.colors, token });
    s.shared = true;
    persist();
    const fresh = makeSwimmer({ id: out.id, strokes: s.strokes, colors: s.colors, t: out.t });
    community.unshift(fresh);
    if (selected === s) { view = 'community'; selected = fresh; } // show it where everyone sees it
    say('Shared! It is now swimming in the community tank.');
  } catch (err) {
    say(err.message);
  } finally {
    s.sharing = false;
    if (window.turnstile && api.widget !== null) window.turnstile.reset(api.widget); // tokens are single-use
    updateTankUi();
  }
}

async function loadCommunity() {
  try {
    const out = await call('/api/drawings?sort=' + (sortSel.value === 'top' ? 'top' : 'recent'));
    const list = [];
    for (const d of Array.isArray(out.drawings) ? out.drawings.slice(0, 100) : []) {
      // Server data is validated like any other input before it is drawn.
      const clean = d && typeof d === 'object' ? sanitizeStrokes(d.strokes) : null;
      if (clean && Number.isSafeInteger(d.id) && !reported.has(d.id)) {
        list.push(makeSwimmer({ id: d.id, strokes: clean, colors: d.colors, t: Number(d.t) || 0 }));
      }
    }
    community = list;
    selected = null;
    updateTankUi();
  } catch (err) { say(err.message); }
}

// ---- Tank ------------------------------------------------------------------
const tank = $('tank'), tctx = tank.getContext('2d');
const tankInfo = $('tankInfo'), tankCount = $('tankCount');
const removeBtn = $('remove'), downloadBtn = $('download'), emptyBtn = $('empty');
const shareBtn = $('share'), reportBtn = $('report');
const tabs = $('tabs'), tabCommunity = $('tabCommunity'), tabMine = $('tabMine'), sortSel = $('sort');
const shareRow = $('shareRow'), shareBox = $('shareBox');
const TW = tank.width, TH = tank.height, SPRITE = 160;
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const reported = new Set();
let mine = [], community = [], view = 'mine', selected = null, notice = '';

const active = () => (view === 'community' ? community : mine);
function say(text) { notice = text; updateTankUi(); }

function renderSprite(list, colors, px, bg) {
  const c = document.createElement('canvas');
  c.width = c.height = px;
  const ctx = c.getContext('2d');
  if (bg) { ctx.fillStyle = bg; ctx.fillRect(0, 0, px, px); }
  const b = bounds(list), m = px * 0.1;
  const s = (px - m * 2) / Math.max(b.w, b.h, 0.02);
  ctx.translate((px - b.w * s) / 2 - b.x0 * s, (px - b.h * s) / 2 - b.y0 * s);
  ctx.scale(s, s);
  ctx.lineWidth = (px * 0.045) / s; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  paintStrokes(ctx, list, colors);
  return c;
}

function makeSwimmer(d) {
  const size = 70 + Math.random() * 40, a = Math.random() * Math.PI * 2, v = 0.25 + Math.random() * 0.35;
  const cols = normalizeColors(d.colors, d.strokes.length); // validated: palette indexes only
  return {
    id: d.id, strokes: d.strokes, colors: cols, t: d.t, shared: d.shared === true, sharing: false,
    score: score(d.strokes), // always computed locally, never taken from stored data
    sprite: renderSprite(d.strokes, cols, SPRITE), size,
    x: size / 2 + Math.random() * (TW - size), y: size / 2 + Math.random() * (TH - size),
    vx: Math.cos(a) * v, vy: Math.sin(a) * v * 0.6, phase: Math.random() * 10,
  };
}

function updateTankUi() {
  const list = active(), isMine = view === 'mine';
  tabCommunity.setAttribute('aria-pressed', String(!isMine));
  tabMine.setAttribute('aria-pressed', String(isMine));
  sortSel.parentElement.hidden = isMine;
  tankCount.textContent = !list.length ? '' : isMine ? list.length + ' / ' + MAX_SAVED : list.length + ' swimming';
  emptyBtn.hidden = !isMine || !list.length;
  removeBtn.hidden = downloadBtn.hidden = !(selected && isMine);
  reportBtn.hidden = !(selected && !isMine);
  shareBtn.hidden = !(selected && isMine && api.on && !selected.shared);
  shareBtn.disabled = !!(selected && selected.sharing);
  shareBtn.textContent = selected && selected.sharing ? 'Sharing…' : 'Share to community';
  if (notice) {
    tankInfo.textContent = notice;
  } else if (selected) {
    const when = selected.t ? new Date(selected.t).toLocaleDateString() : 'some time ago';
    tankInfo.textContent = selected.score + '% match · drawn ' + when + (isMine && selected.shared ? ' · shared' : '');
  } else {
    tankInfo.textContent = isMine
      ? 'Your drawings, saved only in this browser. Click one to inspect it.'
      : 'Drawings from everyone. Click one to inspect or report it.';
  }
}

function frame(ms) {
  const t = ms / 1000, list = active();
  tctx.clearRect(0, 0, TW, TH);
  if (!list.length) {
    tctx.fillStyle = 'rgba(27,21,37,.45)';
    tctx.font = '600 22px system-ui, sans-serif';
    tctx.textAlign = 'center';
    tctx.fillText('The tank is empty. Draw something!', TW / 2, TH / 2);
  }
  for (const s of list) {
    if (!reduceMotion) {
      s.x += s.vx; s.y += s.vy;
      const h = s.size / 2;
      if (s.x < h) { s.x = h; s.vx = Math.abs(s.vx); }
      if (s.x > TW - h) { s.x = TW - h; s.vx = -Math.abs(s.vx); }
      if (s.y < h) { s.y = h; s.vy = Math.abs(s.vy); }
      if (s.y > TH - h) { s.y = TH - h; s.vy = -Math.abs(s.vy); }
    }
    const bob = reduceMotion ? 0 : Math.sin(t * 1.3 + s.phase) * 5;
    const rot = reduceMotion ? 0 : Math.sin(t * 0.9 + s.phase) * 0.12;
    tctx.save();
    tctx.translate(s.x, s.y + bob);
    tctx.rotate(rot);
    if (s === selected) {
      tctx.strokeStyle = '#6c4fd8'; tctx.lineWidth = 3; tctx.setLineDash([8, 6]);
      tctx.beginPath(); tctx.arc(0, 0, s.size * 0.62, 0, Math.PI * 2); tctx.stroke();
    }
    tctx.drawImage(s.sprite, -s.size / 2, -s.size / 2, s.size, s.size);
    tctx.restore();
  }
  requestAnimationFrame(frame);
}

function setView(v) {
  view = v; selected = null; notice = '';
  updateTankUi();
}
tabCommunity.addEventListener('click', () => setView('community'));
tabMine.addEventListener('click', () => setView('mine'));
sortSel.addEventListener('change', loadCommunity);

tank.addEventListener('click', (e) => {
  const r = tank.getBoundingClientRect();
  const x = (e.clientX - r.left) * (TW / r.width), y = (e.clientY - r.top) * (TH / r.height);
  let hit = null;
  for (const s of active()) if (Math.hypot(s.x - x, s.y - y) < s.size * 0.6) hit = s;
  selected = hit; notice = '';
  updateTankUi();
});

saveBtn.addEventListener('click', () => {
  const clean = sanitizeStrokes(strokes);
  if (!clean) return;
  const s = makeSwimmer({ strokes: clean, colors, t: Date.now() });
  mine.push(s);
  if (mine.length > MAX_SAVED) mine.shift();
  strokes = []; colors = [];
  persist(); refresh();
  setView('mine');
  selected = s;
  updateTankUi();
  showStage(false); // the tank takes over; "Draw another" brings the pad back
  if (api.on && shareBox.checked) shareSwimmer(s);
});

shareBtn.addEventListener('click', () => { if (selected) shareSwimmer(selected); });

reportBtn.addEventListener('click', async () => {
  const s = selected;
  if (!s || !Number.isSafeInteger(s.id)) return;
  if (!window.confirm('Report this drawing as inappropriate?')) return;
  reported.add(s.id);
  community = community.filter((c) => c !== s);
  selected = null;
  try { await post('/api/drawings/' + s.id + '/report', {}); say('Thanks. Reported and hidden for you.'); }
  catch (err) { say(err.message); }
});

removeBtn.addEventListener('click', () => {
  mine = mine.filter((s) => s !== selected);
  selected = null;
  persist(); updateTankUi();
});

emptyBtn.addEventListener('click', () => {
  if (!window.confirm('Remove every drawing from your own tank? Shared copies stay in the community tank.')) return;
  mine = []; selected = null;
  persist(); updateTankUi();
});

downloadBtn.addEventListener('click', () => {
  const s = selected;
  if (!s) return;
  renderSprite(s.strokes, s.colors, 800, '#ffffff').toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url; a.download = 'my-logo-' + s.score + '.png';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, 'image/png');
});

// After a drawing is released the pad is hidden so the tank is the main view.
const stage = $('stage'), drawMore = $('drawMore');
function showStage(on) {
  stage.hidden = !on;
  drawMore.hidden = on;
  if (on) sizePad(); // the canvas has no size while hidden
  window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
}
drawMore.addEventListener('click', () => showStage(true));

// ---- Boot ------------------------------------------------------------------
mine = loadMine().map(makeSwimmer);
window.addEventListener('resize', sizePad);
sizePad(); refresh(); updateTankUi();
requestAnimationFrame(frame);

// The community tank switches on if the site's static config file is present.
// (A static file, not an API call, so page loads cost one Worker request, not two.)
(async () => {
  try {
    const cfg = await call('/config.json');
    api.siteKey = typeof cfg.siteKey === 'string' && /^[\w-]{1,100}$/.test(cfg.siteKey) ? cfg.siteKey : '';
    api.on = cfg.community === true;
  } catch { return; }
  if (!api.on) return;
  $('minScore').textContent = String(api.minScore);
  $('minScoreNote').hidden = api.minScore <= 0;
  tabs.hidden = shareRow.hidden = false;
  if (api.siteKey) loadTurnstile();
  setView('community');
  loadCommunity();
})();
