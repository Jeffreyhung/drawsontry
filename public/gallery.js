// Graveyard orbit: a static grid of every launched drawing, loaded a page at a time.
import { PALETTE, bounds, normalizeColors, sanitizeStrokes, score } from './score.js';

const $ = (id) => document.getElementById(id);
const grid = $('gallery'), statusEl = $('galleryStatus'), moreBtn = $('more'), themeToggle = $('themeToggle');
const TILE = 320; // canvas pixels per tile

// theme.js has already set <html data-theme> before first paint.
let dark = document.documentElement.dataset.theme === 'dark';
// The first palette entry is "ink": it follows the theme so it stays visible on either background.
const brushHex = (i) => (i === 0 || !PALETTE[i] ? (dark ? '#f2f2f2' : PALETTE[0].hex) : PALETTE[i].hex);

const ERRORS = {
  rate_limited: 'You have reported a lot recently. Try again later.',
  slow_down: 'Too many requests. Wait a minute and try again.',
};
async function call(path, options) {
  const res = await fetch(path, { credentials: 'omit', ...options });
  let body = null;
  try { body = await res.json(); } catch { /* non-JSON error page */ }
  if (!res.ok) throw new Error(ERRORS[body && body.error] || 'Something went wrong. Try again later.');
  return body;
}

const tiles = []; // { canvas, strokes, colors } so tiles can be repainted when the theme changes

function paint(t) {
  const ctx = t.canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, TILE, TILE);
  const b = bounds(t.strokes), m = TILE * 0.12;
  const s = (TILE - m * 2) / Math.max(b.w, b.h, 0.02);
  ctx.translate((TILE - b.w * s) / 2 - b.x0 * s, (TILE - b.h * s) / 2 - b.y0 * s);
  ctx.scale(s, s);
  ctx.lineWidth = (TILE * 0.03) / s; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  t.strokes.forEach((st, i) => {
    ctx.strokeStyle = brushHex(t.colors[i]);
    ctx.beginPath();
    ctx.moveTo(st[0][0], st[0][1]);
    if (st.length === 1) ctx.lineTo(st[0][0] + 0.0001, st[0][1]);
    for (let k = 1; k < st.length; k++) ctx.lineTo(st[k][0], st[k][1]);
    ctx.stroke();
  });
}

// Everything is built with DOM calls and textContent: server data never becomes HTML.
function addTile(d) {
  const strokes = d && typeof d === 'object' ? sanitizeStrokes(d.strokes) : null;
  if (!strokes || !Number.isSafeInteger(d.id)) return false;
  const t = { canvas: document.createElement('canvas'), strokes, colors: normalizeColors(d.colors, strokes.length) };
  t.canvas.width = t.canvas.height = TILE;
  const when = Number(d.t) ? new Date(Number(d.t)).toLocaleDateString() : '';
  t.canvas.setAttribute('role', 'img');
  t.canvas.setAttribute('aria-label', 'Drawing number ' + d.id);
  paint(t);

  const fig = document.createElement('figure');
  fig.className = 'tile';
  const cap = document.createElement('figcaption');
  cap.append('No. ' + d.id + ' · ' + score(strokes) + '%');
  if (when) cap.append(document.createElement('br'), when);
  const rep = document.createElement('button');
  rep.type = 'button'; rep.className = 'report'; rep.textContent = 'report';
  rep.addEventListener('click', async () => {
    if (!window.confirm('Report this drawing as inappropriate?')) return;
    rep.disabled = true;
    try {
      await call('/api/drawings/' + d.id + '/report', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      });
      fig.remove();
      tiles.splice(tiles.indexOf(t), 1);
      count -= 1; showCount();
    } catch (err) { statusEl.textContent = err.message; rep.disabled = false; }
  });
  fig.append(t.canvas, cap, rep);
  grid.appendChild(fig);
  tiles.push(t);
  return true;
}

let next = null, first = 0, count = 0, loading = false;
const showCount = () => { statusEl.textContent = count ? count + ' in orbit' + (next >= first ? ' so far' : '') : 'Nothing in orbit yet.'; };

async function load() {
  if (loading) return;
  loading = true; moreBtn.disabled = true;
  try {
    // Pages can be empty (old drawings expire, reported ones are hidden), so keep going
    // until something shows up, but never more than a few requests per click.
    for (let tries = 0, added = 0; tries < 4 && !added; tries++) {
      if (next !== null && next < first) break;
      const out = await call(next === null ? '/api/archive' : '/api/archive?page=' + next);
      if (next === null) {
        first = Number.isSafeInteger(out.firstPage) ? out.firstPage : 0;
        next = Number.isSafeInteger(out.page) ? out.page : 0;
      }
      for (const d of Array.isArray(out.drawings) ? out.drawings.slice(0, 100) : []) if (addTile(d)) { added++; count++; }
      next -= 1;
    }
    showCount();
  } catch (err) {
    statusEl.textContent = err.message;
  } finally {
    loading = false; moreBtn.disabled = false;
    moreBtn.hidden = next === null ? false : next < first;
  }
}
moreBtn.addEventListener('click', load);
// Load the next page automatically when the button scrolls into view.
if ('IntersectionObserver' in window) {
  new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) load(); }, { rootMargin: '300px' }).observe(moreBtn);
}

function applyTheme(nextDark, save) {
  dark = nextDark;
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  if (save) { try { localStorage.setItem('theme', dark ? 'dark' : 'light'); } catch { /* storage blocked */ } }
  themeToggle.textContent = dark ? 'Lights on' : 'Lights off';
  themeToggle.setAttribute('aria-pressed', String(dark));
  themeToggle.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
  tiles.forEach(paint);
}
themeToggle.addEventListener('click', () => applyTheme(!dark, true));
applyTheme(dark, false);
load();
