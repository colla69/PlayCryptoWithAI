/**
 * Trendline detection must be causal: a pivot is known k bars after it prints, and a line may
 * use only pivots confirmed by the decision bar. A detector that reads ahead looks excellent in
 * a backtest and cannot be traded.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { swingHighs, lineBreaks } from '../../src/utils/trendlines.js';

const K = 5;

/** Deterministic noisy walk, so the no-repaint test sees many lines and breaks. */
function walk(n, seed = 7) {
  let s = seed;
  const rnd = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32 - 0.5;
  };
  const out = [];
  let v = 50;
  for (let i = 0; i < n; i++) {
    v += rnd() * 0.3 + 0.01 * Math.sin(i / 15);
    out.push(v);
  }
  return out;
}

/** Two lower highs at bars 10 and 22, a drift under the line, then a jump through it at 40. */
function fallingThenBreak() {
  const v = new Array(60).fill(0);
  for (let i = 0; i < 60; i++) v[i] = 100 - 0.5 * i - 3; // well under the line
  v[10] = 100; // first swing high
  v[22] = 94;  // second, lower: line falls 0.5 a bar
  for (let i = 40; i < 60; i++) v[i] = 95; // line at 40 is 85: a clear break that then holds
  return v;
}

describe('swingHighs', () => {
  test('a pivot needs k bars on each side, and a tie is not a pivot', () => {
    const v = [1, 2, 3, 4, 5, 9, 5, 4, 3, 2, 1, 2, 3, 4, 5, 8, 8, 5, 4, 3, 2, 1];
    assert.deepEqual(swingHighs(v, K), [5]);
  });

  test('the last k bars cannot hold a pivot yet', () => {
    const v = walk(200);
    for (const i of swingHighs(v, K)) assert.ok(i + K <= v.length - 1);
  });
});

describe('lineBreaks', () => {
  test('a clean break of a falling line fires once, on the first bar above it', () => {
    const v = fallingThenBreak();
    const events = lineBreaks({ pivotValues: v, closeValues: v, margin: 1, k: K });
    assert.equal(events.length, 1);
    assert.equal(events[0].t, 40);
    assert.equal(events[0].p1, 10);
    assert.equal(events[0].p2, 22);
    assert.equal(events[0].line, 85);
  });

  test('a flat or steadily falling series gives no event', () => {
    const flat = new Array(120).fill(50);
    const falling = flat.map((x, i) => x - 0.1 * i);
    for (const v of [flat, falling]) {
      assert.deepEqual(lineBreaks({ pivotValues: v, closeValues: v, margin: 0.5, k: K }), []);
    }
  });

  test('a line whose first anchor is older than maxAge is not used', () => {
    const v = fallingThenBreak();
    assert.deepEqual(lineBreaks({ pivotValues: v, closeValues: v, margin: 1, k: K, maxAge: 20 }), []);
  });

  test('the flat control breaks later than the sloped line, at the second pivot', () => {
    const v = fallingThenBreak();
    for (let i = 40; i < 50; i++) v[i] = 90; // above the sloped line (85), under the pivot (94)
    for (let i = 50; i < 60; i++) v[i] = 96;
    const sloped = lineBreaks({ pivotValues: v, closeValues: v, margin: 1, k: K });
    const flat = lineBreaks({ pivotValues: v, closeValues: v, margin: 1, k: K, flat: true });
    assert.equal(sloped[0].t, 40);
    assert.equal(flat[0].t, 50);
    assert.equal(flat[0].line, 94);
  });

  test('no repaint: cutting the series short never changes an earlier event', () => {
    const v = walk(600);
    const margin = v.map(() => 0.02);
    const full = lineBreaks({ pivotValues: v, closeValues: v, margin, k: K });
    assert.ok(full.length >= 10, `the walk should break many lines, got ${full.length}`);

    for (let cut = 30; cut <= v.length; cut += 7) {
      const part = lineBreaks({
        pivotValues: v.slice(0, cut), closeValues: v.slice(0, cut), margin: margin.slice(0, cut), k: K,
      });
      assert.deepEqual(part, full.filter((e) => e.t < cut), `events changed when cut at ${cut}`);
    }
  });

  test('a pivot is not used before it is confirmed', () => {
    const v = fallingThenBreak();
    // Break at bar 25: the second high (22) is confirmed only at 27, so no line exists yet.
    for (let i = 25; i < 60; i++) v[i] = 99;
    const events = lineBreaks({ pivotValues: v, closeValues: v, margin: 1, k: K });
    assert.deepEqual(events, []);
  });
});
