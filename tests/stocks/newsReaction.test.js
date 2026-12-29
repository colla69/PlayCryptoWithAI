/**
 * The news measurement: a release is bought on a bar that starts after it came out, scored on
 * the bars before the open only, and one stock is not bought twice while a trade runs.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { releaseEvents } from '../../src/stocks/newsReaction.js';

const MIN = 60_000;
const PRE_OPEN = Date.UTC(2026, 11, 1, 9, 0); // 04:00 New York
const OPEN = Date.UTC(2026, 11, 1, 14, 30);
const settings = {
  minPrice: 1, maxPrice: 20, reactMinutes: 2, maxEntryGapMinutes: 5, marks: [5, 15], bestWorstMinutes: 30,
  runPct: 20, runMinutes: 60, stopPct: 4, targetPct: 8, bracketMinutes: 60,
};
const window = { fromMs: PRE_OPEN, toMs: PRE_OPEN + 300 * MIN };

/** A minute bar that opens `minute` minutes after the pre-market start. */
const bar = (minute, open, high, low, close, volume = 5000) => [(PRE_OPEN + minute * MIN) / 1000, open, high, low, close, volume];
const flat = (minute, price) => bar(minute, price, price, price, price);
const morningOf = (symbols) => ({ date: '2026-12-01', session: { preOpen: PRE_OPEN, open: OPEN }, symbols });
const stock = (pre, extra = {}) => ({ prevClose: 2, prevDate: '2026-11-30', pre, ...extra });
/** A press release stamped `minute` minutes after the pre-market start. */
const release = (minute, symbols = ['AAA'], id = `r${minute}`) => ({ id, t: PRE_OPEN + minute * MIN, symbols, headline: id });

const find = (symbols, items, extra = {}) => releaseEvents(morningOf(symbols), items, { settings, ...window, ...extra });

test('a release is bought at the open of the first bar starting two minutes after it', () => {
  // Bars at minutes 10, 11 and 13: minute 11 starts too soon after a release stamped 10.
  const pre = [flat(10, 3), bar(11, 3.5, 3.5, 3.5, 3.5), bar(13, 4, 4.2, 4, 4.1), flat(14, 4.1)];
  const { events, left } = find({ AAA: stock(pre) }, [release(10)]);
  assert.deepEqual(left, { severalStocks: 0, notStored: 0, thin: 0, price: 0, repeat: 0 });
  assert.equal(events.length, 1);
  const [event] = events;
  assert.equal(event.symbol, 'AAA');
  assert.equal(event.at, PRE_OPEN + 10 * MIN);
  assert.equal(event.entryAt, PRE_OPEN + 13 * MIN);
  assert.equal(event.entry, 4);
  assert.equal(event.minutesToOpen, 330 - 13);
  assert.ok(Math.abs(event.movedPct - 100) < 1e-9); // 4 against a last close of 2
  assert.deepEqual(event.items.map((item) => item.id), ['r10']);
});

test('a release with no bar soon after it is too thin to buy', () => {
  // The next bar starts 8 minutes after the release: later than 2 + 5.
  const { events, left } = find({ AAA: stock([flat(10, 3), flat(18, 3)]) }, [release(10)]);
  assert.equal(events.length, 0);
  assert.equal(left.thin, 1);
  // 7 minutes after is the last bar still taken.
  assert.equal(find({ AAA: stock([flat(10, 3), flat(17, 3)]) }, [release(10)]).events.length, 1);
});

test('releases naming several stocks, unknown stocks and unwanted kinds are left out', () => {
  const symbols = { AAA: stock([flat(12, 3)]), BBB: stock([flat(12, 3)]) };
  const items = [release(10, ['AAA', 'BBB'], 'two'), release(10, ['ZZZ'], 'unknown'), release(10, ['BBB'], 'kind')];
  const { events, left } = find(symbols, items, { keep: (symbol) => symbol !== 'BBB' });
  assert.equal(events.length, 0);
  assert.equal(left.severalStocks, 1);
  assert.equal(left.notStored, 2);
});

test('the price band is read on the price paid, not on the last close', () => {
  // Last close 2 (inside the band), but the release is bought at 25.
  const { events, left } = find({ AAA: stock([flat(12, 25)]) }, [release(10)]);
  assert.equal(events.length, 0);
  assert.equal(left.price, 1);
});

test('releases outside the window are ignored, and the window ends before toMs', () => {
  const pre = [flat(2, 3), flat(302, 3)];
  const { events, left } = find({ AAA: stock(pre) }, [release(-1), release(300)]);
  assert.equal(events.length, 0);
  assert.deepEqual(left, { severalStocks: 0, notStored: 0, thin: 0, price: 0, repeat: 0 });
});

test('releases bought on the same bar are one event', () => {
  const pre = [flat(13, 3), flat(14, 3)];
  const { events, left } = find({ AAA: stock(pre) }, [release(11, ['AAA'], 'second'), release(10, ['AAA'], 'first')]);
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].items.map((item) => item.id), ['first', 'second']);
  assert.equal(events[0].at, PRE_OPEN + 10 * MIN);
  assert.equal(left.repeat, 0);
});

test('a stock is not bought again while its earlier trade can still be running', () => {
  const pre = [flat(12, 3), flat(42, 3), flat(72, 3)];
  // Entries at minutes 12, 42 (30 minutes later: repeat) and 72 (60 minutes later: a new trade).
  const { events, left } = find({ AAA: stock(pre) }, [release(10), release(40), release(70)]);
  assert.deepEqual(events.map((event) => event.entryAt), [PRE_OPEN + 12 * MIN, PRE_OPEN + 72 * MIN]);
  assert.equal(left.repeat, 1);
});

test('nothing after the open is read: the last price before it stands in', () => {
  // Bought at minute 327 (three minutes before the open) at 3; the stock opens at 6.
  const pre = [flat(327, 3), bar(328, 3, 3.03, 3, 3.03), flat(329, 3.03)];
  const day = [bar(330, 6, 6.5, 6, 6.5), flat(331, 6.5)];
  const [event] = find({ AAA: stock(pre, { day }) }, [release(325)], { toMs: OPEN }).events;
  assert.equal(event.entry, 3);
  assert.ok(Math.abs(event.fwd[5] - 0.01) < 1e-9);
  assert.ok(Math.abs(event.fwd[15] - 0.01) < 1e-9);
  assert.ok(Math.abs(event.best - 0.01) < 1e-9);
  assert.ok(Math.abs(event.bestRun - 0.01) < 1e-9);
  assert.ok(Math.abs(event.bracketR - 0.25) < 1e-9); // +1% against a 4% stop
});

test('a split since the last close is taken into the move', () => {
  // 1-for-10 reverse split: the last close of 0.5 is 5 in today's shares.
  const [event] = find({ AAA: stock([flat(12, 5.5)], { prevClose: 0.5, splitRatio: 10 }) }, [release(10)]).events;
  assert.ok(Math.abs(event.movedPct - 10) < 1e-9);
});

test('a stock without a last close still gives an event, with no move', () => {
  const [event] = find({ AAA: stock([flat(12, 3)], { prevClose: null }) }, [release(10)]).events;
  assert.equal(event.movedPct, null);
  assert.equal(event.entry, 3);
});
