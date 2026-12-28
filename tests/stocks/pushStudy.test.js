/**
 * The push measurement: a push is known from closed bars only, the buy is the next bar's
 * open, and the generic trade is read the cautious way.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pushEvents, summarize } from '../../src/stocks/pushStudy.js';

const MIN = 60_000;
const PRE_OPEN = Date.UTC(2026, 11, 1, 9, 0); // 04:00 New York
const OPEN = Date.UTC(2026, 11, 1, 14, 30);
const filter = { minGapPct: 10, minVolume: 1000, minPrice: 1, maxPrice: 20 };
const settings = {
  quietMinutes: 30, maxEntryGapMinutes: 2, marks: [5, 15], bestWorstMinutes: 30,
  runPct: 20, runMinutes: 120, stopPct: 4, targetPct: 8, bracketMinutes: 60,
};
const window = { fromMs: PRE_OPEN, toMs: OPEN + 90 * MIN };

/** A minute bar that opens `minute` minutes after the pre-market start. */
const bar = (minute, open, high, low, close, volume = 5000) => [(PRE_OPEN + minute * MIN) / 1000, open, high, low, close, volume];
/** A flat bar at one price. */
const flat = (minute, price, volume = 5000) => bar(minute, price, price, price, price, volume);
const morningOf = (symbols) => ({ date: '2026-12-01', session: { preOpen: PRE_OPEN, open: OPEN }, symbols });
const stock = (pre, prevClose = 2) => ({ prevClose, prevDate: '2026-11-30', pre });

const find = (symbols, extra = {}) => pushEvents(morningOf(symbols), { filter, settings, ...window, ...extra });

test('a push is a close above every earlier high, bought at the next open', () => {
  const { events, thin } = find({ AAA: stock([flat(0, 3), bar(1, 3, 3.2, 3, 3.2), bar(2, 3.3, 3.4, 3.3, 3.4)]) });
  assert.equal(thin, 0);
  // Minute 0 is the first new high of the day; minute 1 comes too soon after it.
  assert.equal(events.length, 1);
  const [event] = events;
  assert.equal(event.symbol, 'AAA');
  assert.equal(event.at, PRE_OPEN + MIN); // the close of the push bar
  assert.equal(event.entry, 3); // the open of minute 1
  assert.equal(event.entryAt, PRE_OPEN + MIN);
  assert.equal(event.first, true);
  assert.equal(event.beforeOpen, true);
  assert.equal(event.sharesToday, 5000);
  assert.equal(event.dollarsToday, 15_000);
});

test('a new high within the quiet period is no second push, and a later one is', () => {
  const pre = [flat(0, 3), flat(1, 3), bar(10, 3, 3.1, 3, 3.1), bar(11, 3.1, 3.1, 3.1, 3.1), bar(45, 3.1, 3.3, 3.1, 3.3), flat(46, 3.3)];
  const { events } = find({ AAA: stock(pre) });
  assert.deepEqual(events.map((event) => event.at), [PRE_OPEN + MIN, PRE_OPEN + 46 * MIN]);
  assert.deepEqual(events.map((event) => event.first), [true, false]);
});

test('a high reached inside a bar counts against a later close', () => {
  // Minute 1 spikes to 3.5 and closes at 3.0: a close at 3.4 later is not a new high.
  const pre = [flat(0, 3), bar(1, 3, 3.5, 3, 3), bar(40, 3, 3.4, 3, 3.4), flat(41, 3.4)];
  const { events } = find({ AAA: stock(pre) });
  assert.equal(events.length, 1);
});

test('a stock is not pushed while it fails the listing filter', () => {
  // +5% over the last close: under the 10% gap the filter asks for, then +50%.
  const pre = [flat(0, 2.1), flat(1, 2.1), bar(40, 2.1, 3, 2.1, 3), flat(41, 3)];
  const { events } = find({ AAA: stock(pre) });
  assert.deepEqual(events.map((event) => event.at), [PRE_OPEN + 41 * MIN]);
  assert.equal(events[0].first, true);
});

test('a push with no bar to buy at within the limit is counted as thin', () => {
  const late = find({ AAA: stock([flat(0, 3), flat(5, 3)]) });
  assert.deepEqual([late.events.length, late.thin], [0, 1]);
  const last = find({ AAA: stock([flat(0, 3)]) });
  assert.deepEqual([last.events.length, last.thin], [0, 1]);
});

test('pushes outside the window and symbols not kept are left out', () => {
  const symbols = { AAA: stock([flat(0, 3), flat(1, 3)]), BBB: stock([flat(0, 3), flat(1, 3)]) };
  assert.equal(find(symbols, { fromMs: PRE_OPEN + 10 * MIN }).events.length, 0);
  assert.deepEqual(find(symbols, { keep: (symbol) => symbol !== 'BBB' }).events.map((event) => event.symbol), ['AAA']);
});

test('rank counts the listed stocks that are up more at that minute', () => {
  const symbols = {
    AAA: stock([flat(0, 3), flat(1, 3)]), // +50%
    BBB: stock([flat(0, 4), flat(1, 4)]), // +100%
    CCC: stock([flat(5, 5), flat(6, 5)]), // +150%, but not on the list before minute 6
  };
  const { events } = find(symbols);
  const rankOf = Object.fromEntries(events.map((event) => [event.symbol, event.rank]));
  assert.deepEqual(rankOf, { AAA: 2, BBB: 1, CCC: 1 });
});

test('stop and target inside one bar count as the stop', () => {
  const pre = [flat(0, 3), bar(1, 3, 3.3, 2.8, 3.2), flat(2, 3.2)];
  const [event] = find({ AAA: stock(pre) }).events;
  assert.equal(event.bracketR, -1);
});

test('a bar that opens beyond the stop is sold at that open, worse than -1 R', () => {
  const pre = [flat(0, 3), flat(1, 3), flat(2, 2.7)];
  const [event] = find({ AAA: stock(pre) }).events;
  assert.ok(Math.abs(event.bracketR - -2.5) < 1e-9); // -10% against a 4% stop
});

test('the target pays its full distance, and no hit means a sale at the last close in time', () => {
  const won = find({ AAA: stock([flat(0, 3), flat(1, 3), bar(2, 3, 3.3, 3, 3.3)]) }).events[0];
  assert.equal(won.bracketR, 2);
  // 3.06 at minute 50, then a rise after the 60 minutes are over that must not count.
  const timed = find({ AAA: stock([flat(0, 3), flat(1, 3), flat(50, 3.06), flat(90, 3.2)]) }).events[0];
  assert.ok(Math.abs(timed.bracketR - 0.5) < 1e-9);
});

test('returns after each mark use the last close before the mark', () => {
  const pre = [flat(0, 3), flat(1, 3), flat(3, 3.03), flat(8, 3.09), flat(31, 3.3)];
  const [event] = find({ AAA: stock(pre) }).events;
  assert.ok(Math.abs(event.fwd[5] - 0.01) < 1e-9);
  assert.ok(Math.abs(event.fwd[15] - 0.03) < 1e-9);
  assert.ok(Math.abs(event.best - 0.03) < 1e-9); // the bar of minute 31 closes 31 minutes after the buy
  assert.ok(Math.abs(event.bestRun - 0.1) < 1e-9);
});

test('summarize reports per-morning figures beside the pooled mean', () => {
  const event = (date, bracketR) => ({ date, bracketR, fwd: { 5: bracketR / 100, 15: bracketR / 100 }, best: 0.05, worst: -0.02, bestRun: bracketR > 0 ? 0.25 : 0.05 });
  // One busy losing morning and two quiet winning ones.
  const events = [event('2026-12-01', -1), event('2026-12-01', -1), event('2026-12-01', -1), event('2026-12-01', -1), event('2026-12-02', 2), event('2026-12-03', 2)];
  const s = summarize(events, settings);
  assert.equal(s.n, 6);
  assert.equal(s.bracketR, 0);
  assert.equal(s.days, 3);
  assert.equal(s.daysUp, 2);
  assert.equal(s.dayMeanR, 1);
  assert.ok(Math.abs(s.dayT - 1) < 1e-9);
  assert.ok(Math.abs(s.ran - 2 / 6) < 1e-9);
  assert.ok(Math.abs(s.up[15] - 2 / 6) < 1e-9);
  assert.deepEqual(summarize([], settings), { n: 0 });
});
