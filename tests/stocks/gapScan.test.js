/**
 * The gap scan may not see the future. These pin the three properties everything else rests
 * on: a minute bar is invisible until it has closed, nothing after `asOf` can change a scan,
 * and a delayed feed is the same scan read earlier — not a second code path.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BAR_MS, effectivePrevClose, symbolStates, symbolRow, scanAt, passes, firstDetection,
} from '../../src/stocks/gapScan.js';

const PRE_OPEN = Date.UTC(2026, 11, 22, 9, 0); // 04:00 New York
const OPEN = Date.UTC(2026, 11, 22, 14, 30);
const at = (minute) => PRE_OPEN + minute * BAR_MS;
const bar = (minute, close, volume) => [at(minute) / 1000, close, close, close, close, volume];

// Deterministic pseudo-random walk, so the brute-force comparisons cover many shapes.
function walk(seed, minutes, start = 2) {
  let x = seed;
  const next = () => {
    x = (x * 1103515245 + 12345) % 2147483648;
    return x / 2147483648;
  };
  const bars = [];
  let price = start;
  for (let m = 0; m < minutes; m++) {
    if (next() < 0.35) continue; // no trade this minute
    price = Math.max(0.2, price * (1 + (next() - 0.47) * 0.08));
    bars.push(bar(m, Number(price.toFixed(4)), Math.round(next() * 20000)));
  }
  return bars;
}

const morningOf = (symbols) => ({ session: { preOpen: PRE_OPEN, open: OPEN }, symbols });

test('a minute bar is invisible until it has closed', () => {
  const entry = { prevClose: 2, pre: [bar(10, 3, 500)] };
  assert.equal(symbolRow('X', entry, at(10), PRE_OPEN), null);
  assert.equal(symbolRow('X', entry, at(11) - 1, PRE_OPEN), null);
  assert.deepEqual(symbolRow('X', entry, at(11), PRE_OPEN), {
    symbol: 'X', time: at(11), price: 3, volume: 500, gapPct: 50,
  });
});

test('bars after asOf cannot change the scan', () => {
  const asOf = at(120);
  const symbols = {};
  for (let i = 1; i <= 8; i++) symbols[`S${i}`] = { prevClose: 2, pre: walk(i, 330) };
  const before = scanAt(morningOf(symbols), asOf);

  const tampered = {};
  for (const [symbol, entry] of Object.entries(symbols)) {
    tampered[symbol] = {
      ...entry,
      // Every bar still open at asOf, or later, replaced by something absurd.
      pre: entry.pre.map((b) => (b[0] * 1000 + BAR_MS > asOf ? [b[0], 999, 999, 999, 999, 9e9] : b)),
      day: [bar(331, 999, 9e9)],
    };
  }
  assert.deepEqual(scanAt(morningOf(tampered), asOf), before);
  assert.ok(before.length > 0);
});

test('a delayed feed is the same scan read earlier', () => {
  const symbols = {};
  for (let i = 1; i <= 6; i++) symbols[`S${i}`] = { prevClose: 2, pre: walk(i * 7, 330) };
  const morning = morningOf(symbols);
  const delayMs = 15 * BAR_MS;
  for (const minute of [16, 60, 200, 330]) {
    assert.deepEqual(scanAt(morning, at(minute), { delayMs }), scanAt(morning, at(minute) - delayMs));
  }
});

test('volume counts from the session start, across pre-market and regular bars', () => {
  const entry = {
    prevClose: 10,
    pre: [[(PRE_OPEN - BAR_MS) / 1000, 11, 11, 11, 11, 7777], bar(0, 11, 100), bar(5, 12, 200)],
    day: [bar(330, 13, 400)],
  };
  const states = [...symbolStates(entry, PRE_OPEN)];
  assert.deepEqual(states.map((s) => s.volume), [100, 300, 700]);
  assert.ok(Math.abs(states.at(-1).gapPct - 30) < 1e-9);
});

test('a split taking effect this morning is not a gap', () => {
  // APVO 2026-12-21, 1-for-9: closed 0.272, opened near 2.29.
  const raw = { prevClose: 0.272, pre: [bar(0, 2.29, 1000)] };
  const adjusted = { ...raw, splitRatio: 9 };
  assert.ok(symbolRow('APVO', raw, at(1), PRE_OPEN).gapPct > 700);
  assert.ok(Math.abs(effectivePrevClose(adjusted) - 2.448) < 1e-9);
  const { gapPct } = symbolRow('APVO', adjusted, at(1), PRE_OPEN);
  assert.ok(gapPct < 0 && gapPct > -10, `gap ${gapPct}`);
});

test('a stock without a previous close is never listed', () => {
  assert.equal(effectivePrevClose({ pre: [bar(0, 5, 100)] }), null);
  assert.equal(symbolRow('X', { prevClose: 0, pre: [bar(0, 5, 100)] }, at(5), PRE_OPEN), null);
});

test('passes applies each bound inclusively', () => {
  const row = { gapPct: 10, volume: 50000, price: 1 };
  assert.equal(passes(row, { minGapPct: 10, minVolume: 50000, minPrice: 1, maxPrice: 20 }), true);
  assert.equal(passes(row, { minGapPct: 10.01 }), false);
  assert.equal(passes(row, { minVolume: 50001 }), false);
  assert.equal(passes(row, { minPrice: 1.01 }), false);
  assert.equal(passes({ ...row, price: 20.01 }, { maxPrice: 20 }), false);
  assert.equal(passes(row), true);
});

test('firstDetection equals scanning minute by minute', () => {
  const filter = { minGapPct: 10, minVolume: 30000 };
  let found = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const entry = { prevClose: 2, pre: walk(seed, 330) };
    for (const delayMinutes of [0, 15]) {
      for (const fromMinute of [0, 180]) {
        const delayMs = delayMinutes * BAR_MS;
        const toMs = OPEN + delayMs;
        let expected = null;
        for (let t = at(fromMinute); t <= toMs && !expected; t += BAR_MS) {
          const row = symbolRow('X', entry, t - delayMs, PRE_OPEN);
          if (row && passes(row, filter)) {
            expected = { symbol: 'X', detectedAt: t, price: row.price, volume: row.volume, gapPct: row.gapPct };
          }
        }
        const actual = firstDetection('X', entry, filter, {
          fromMs: at(fromMinute), toMs, sessionStartMs: PRE_OPEN, delayMs,
        });
        assert.deepEqual(actual, expected, `seed ${seed} delay ${delayMinutes} from ${fromMinute}`);
        if (expected) found++;
      }
    }
  }
  assert.ok(found > 20, `only ${found} detections — the fixture no longer exercises the rule`);
});

test('a delayed detection shows the price as it was, at the later time', () => {
  const entry = { prevClose: 2, pre: [bar(10, 3, 60000), bar(20, 4, 1000)] };
  const filter = { minGapPct: 10, minVolume: 50000 };
  const window = { fromMs: PRE_OPEN, toMs: OPEN, sessionStartMs: PRE_OPEN };
  const live = firstDetection('X', entry, filter, window);
  const late = firstDetection('X', entry, filter, { ...window, delayMs: 15 * BAR_MS });
  assert.equal(live.detectedAt, at(11));
  assert.equal(late.detectedAt, at(26));
  assert.equal(late.price, 3); // the real price at 04:26 is 4
});
