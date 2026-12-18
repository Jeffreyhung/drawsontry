// Unit tests for the code shared by the page and the Worker. Run with `npm test`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { LIMITS, PALETTE, COMMUNITY_MIN_SCORE, normalizeColors, bounds, sanitizeStrokes, score } from '../public/score.js';

const line = (n) => Array.from({ length: n }, (_, i) => [i / (n - 1), 0.5]);

test('sanitizeStrokes accepts a normal drawing and returns a copy', () => {
  const input = [[[0.1, 0.2], [0.3, 0.4]]];
  const out = sanitizeStrokes(input);
  assert.deepEqual(out, input);
  assert.notEqual(out, input);
});

test('sanitizeStrokes rejects anything that is not a well-formed drawing', () => {
  const bad = [
    null, undefined, 'x', 42, {}, [], [[]], [['a']], [[[0.1]]], [[[0.1, 0.2, 0.3]]],
    [[['0.1', 0.2]]], [[[NaN, 0.2]]], [[[Infinity, 0.2]]], [[[-0.5, 0.2]]], [[[0.1, 1.5]]],
    [[{ 0: 0.1, 1: 0.2 }]],
  ];
  for (const b of bad) assert.equal(sanitizeStrokes(b), null, JSON.stringify(b));
});

test('sanitizeStrokes enforces the size limits', () => {
  const dot = [[0.5, 0.5], [0.6, 0.6]];
  assert.ok(sanitizeStrokes(Array.from({ length: LIMITS.maxStrokes }, () => dot)));
  assert.equal(sanitizeStrokes(Array.from({ length: LIMITS.maxStrokes + 1 }, () => dot)), null);
  assert.ok(sanitizeStrokes([line(LIMITS.maxPoints)]));
  assert.equal(sanitizeStrokes([line(LIMITS.maxPoints + 1)]), null);
});

test('normalizeColors always returns valid palette indices', () => {
  assert.deepEqual(normalizeColors([1, 2, 3], 3), [1, 2, 3]);
  assert.deepEqual(normalizeColors(undefined, 2), [0, 0]);
  assert.deepEqual(normalizeColors('<script>', 2), [0, 0]);
  assert.deepEqual(normalizeColors([PALETTE.length, -1, 1.5, '2', null], 5), [0, 0, 0, 0, 0]);
  // A list of the wrong length is ignored entirely.
  assert.deepEqual(normalizeColors([1, 2, 3, 4], 2), [0, 0]);
  assert.deepEqual(normalizeColors([1], 3), [0, 0, 0]);
});

test('palette entries are plain hex colours', () => {
  assert.ok(PALETTE.length >= 2);
  for (const p of PALETTE) { assert.match(p.hex, /^#[0-9a-f]{6}$/); assert.equal(typeof p.name, 'string'); }
});

test('bounds reports the box around a drawing', () => {
  const b = bounds([[[0.2, 0.3], [0.6, 0.9]]]);
  for (const [k, v] of Object.entries({ x0: 0.2, y0: 0.3, w: 0.4, h: 0.6 })) assert.ok(Math.abs(b[k] - v) < 1e-9, k);
});

test('score is a whole number from 0 to 100 and the same every time', () => {
  let s = 1; const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const drawings = [
    [line(2)],
    [Array.from({ length: 60 }, (_, i) => [0.5 + 0.3 * Math.cos(i / 59 * 6.283), 0.5 + 0.3 * Math.sin(i / 59 * 6.283)])],
    [Array.from({ length: 80 }, () => [rnd(), rnd()])],
    [Array.from({ length: LIMITS.maxPoints }, () => [rnd(), rnd()])], // worst case allowed
  ];
  for (const d of drawings) {
    const a = score(d);
    assert.ok(Number.isInteger(a) && a >= 0 && a <= 100, String(a));
    assert.equal(score(d), a);
  }
});

test('a flat line is not mistaken for the logo', () => {
  assert.ok(score([line(40)]) < 50);
});

test('scoring the largest allowed drawing stays fast', () => {
  let s = 7; const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const big = Array.from({ length: LIMITS.maxStrokes }, () => Array.from({ length: 31 }, () => [rnd(), rnd()]));
  const t = performance.now(); score(big);
  assert.ok(performance.now() - t < 500); // Workers allow very little CPU time per request
});

test('the launch threshold is a valid percentage', () => {
  assert.ok(Number.isInteger(COMMUNITY_MIN_SCORE) && COMMUNITY_MIN_SCORE >= 0 && COMMUNITY_MIN_SCORE <= 100);
});
