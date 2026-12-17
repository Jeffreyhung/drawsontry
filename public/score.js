// Shared by the browser and the Worker: validation + similarity scoring.
// Pure JS (no canvas) so the server can re-score every submission itself.
export const LIMITS = { maxStrokes: 80, maxPoints: 2500 };

// Brush colours. Drawings store an index into this list per stroke, never a colour string,
// so untrusted data can only ever pick one of these.
export const PALETTE = [
  { name: 'Ink', hex: '#1b1525' },
  { name: 'Purple', hex: '#6c4fd8' },
  { name: 'Pink', hex: '#e1567c' },
  { name: 'Orange', hex: '#f0803c' },
  { name: 'Yellow', hex: '#e0a800' },
  { name: 'Green', hex: '#2ba185' },
  { name: 'Blue', hex: '#3c74dd' },
];

// Always returns one valid palette index per stroke; anything invalid becomes the default ink.
export function normalizeColors(input, count) {
  const out = new Array(count).fill(0);
  if (!Array.isArray(input) || input.length !== count) return out;
  for (let i = 0; i < count; i++) {
    const c = input[i];
    if (Number.isInteger(c) && c >= 0 && c < PALETTE.length) out[i] = c;
  }
  return out;
}
// Minimum match (0-100) a drawing needs to join the community tank. 0 = no requirement.
// The browser and the Worker both read this one value.
export const COMMUNITY_MIN_SCORE = 0;

const N = 64, PAD = 5, BOX = N - PAD * 2;
const RADIUS = 2.5;       // half pen width on the grid
const SCORE_K = 3.5;      // lower = stricter
const MAX_SAMPLES = 200000;

// The logo, rasterised to a 64x64 bitmap (4 bits per hex digit).
const REF_HEX = '0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000003c000000000000007e00000000000000ff00000000000001ff80000000000001ff80000000000003e7c0000000000007c3e0000000000007c3e000000000000f81f000000000000f81f000000000001f00f800000000003e007c00000000003e007c00000000007e003e00000000007f003e00000000003f801f00000000001fc01f000000000007f00f800000000003f807c00000000200fc07c000000007807c03e000000007c03e03e00000000ff01f01f00000001ff80f81f80000001ffc0fc0f80000003efe07c07c0000003e3f03e07c0000007c1f03e03e000000780f81f03f000000fc07c1f01f000000fe07e0f80f8000007f03e0780f8000001f81f07c07c000000fc1f07c07c0000007c0f83c03e0000c03e0f83e03f0000f01f0783e01f0001f01f07c1e00f8001f00f07c1e00f8003e00f83c1f007c003e00f83c1f007e007c00783e1f003e0078007c3e1f001e007ffffc3e1f003e007ffffc1fff07fe003ffffc1fff07fc001ffffc1fff07f8000ffffc1fff07e0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000';

function distanceTransform(mask) {
  const INF = 1e6, dt = new Float32Array(N * N);
  for (let i = 0; i < dt.length; i++) dt[i] = mask[i] ? 0 : INF;
  const A = 1, B = Math.SQRT2;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x; let v = dt[i];
    if (x > 0) v = Math.min(v, dt[i - 1] + A);
    if (y > 0) {
      v = Math.min(v, dt[i - N] + A);
      if (x > 0) v = Math.min(v, dt[i - N - 1] + B);
      if (x < N - 1) v = Math.min(v, dt[i - N + 1] + B);
    }
    dt[i] = v;
  }
  for (let y = N - 1; y >= 0; y--) for (let x = N - 1; x >= 0; x--) {
    const i = y * N + x; let v = dt[i];
    if (x < N - 1) v = Math.min(v, dt[i + 1] + A);
    if (y < N - 1) {
      v = Math.min(v, dt[i + N] + A);
      if (x < N - 1) v = Math.min(v, dt[i + N + 1] + B);
      if (x > 0) v = Math.min(v, dt[i + N - 1] + B);
    }
    dt[i] = v;
  }
  return dt;
}

const REF = new Uint8Array(N * N);
let REF_COUNT = 0;
for (let i = 0; i < REF_HEX.length; i++) {
  const v = parseInt(REF_HEX[i], 16);
  for (let k = 0; k < 4; k++) if ((v >> (3 - k)) & 1) { REF[i * 4 + k] = 1; REF_COUNT++; }
}
const REF_DT = distanceTransform(REF);

export function bounds(strokes) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const st of strokes) for (const p of st) {
    if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0];
    if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1];
  }
  return { x0, y0, w: x1 - x0, h: y1 - y0 };
}

// Returns a clean copy of untrusted stroke data, or null if it is not valid.
export function sanitizeStrokes(input) {
  if (!Array.isArray(input) || input.length === 0 || input.length > LIMITS.maxStrokes) return null;
  let pts = 0; const out = [];
  for (const st of input) {
    if (!Array.isArray(st) || st.length === 0) return null;
    const s2 = [];
    for (const p of st) {
      if (!Array.isArray(p) || p.length !== 2) return null;
      const x = p[0], y = p[1];
      if (typeof x !== 'number' || typeof y !== 'number') return null;
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) return null;
      s2.push([Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000]);
      if (++pts > LIMITS.maxPoints) return null;
    }
    out.push(s2);
  }
  return out;
}

// 0..100: how closely the strokes match the logo, ignoring position and size.
export function score(strokes) {
  if (!strokes.length) return 0;
  const b = bounds(strokes);
  if (Math.max(b.w, b.h) < 0.08) return 0; // too tiny to judge
  const s = BOX / Math.max(b.w, b.h);
  const ox = (N - b.w * s) / 2 - b.x0 * s, oy = (N - b.h * s) / 2 - b.y0 * s;
  const thin = new Uint8Array(N * N);
  const plot = (x, y) => {
    const xi = Math.min(N - 1, Math.max(0, Math.round(x))), yi = Math.min(N - 1, Math.max(0, Math.round(y)));
    thin[yi * N + xi] = 1;
  };
  let samples = 0;
  for (const st of strokes) {
    let px = st[0][0] * s + ox, py = st[0][1] * s + oy;
    plot(px, py);
    for (let i = 1; i < st.length; i++) {
      const x = st[i][0] * s + ox, y = st[i][1] * s + oy;
      const steps = Math.ceil(Math.max(Math.abs(x - px), Math.abs(y - py)) * 2) || 1;
      samples += steps;
      if (samples > MAX_SAMPLES) return 0; // absurd amount of ink
      for (let k = 1; k <= steps; k++) plot(px + (x - px) * k / steps, py + (y - py) * k / steps);
      px = x; py = y;
    }
  }
  const dt = distanceTransform(thin);
  let n = 0, toRef = 0, fromRef = 0;
  for (let i = 0; i < dt.length; i++) {
    const d = dt[i] - RADIUS;
    if (d <= 0) { n++; toRef += REF_DT[i]; }
    else if (REF[i]) fromRef += d;
  }
  if (!n) return 0;
  const d = toRef / n + fromRef / REF_COUNT; // stray ink + missing ink
  return Math.round(100 * Math.exp(-d / SCORE_K));
}
