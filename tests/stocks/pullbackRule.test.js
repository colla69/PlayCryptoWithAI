/**
 * The first-pullback rule: when an order is placed, when the rule gives up, and how a minute
 * bar is read for fills — always the cautious way, and never from a bar that has not closed.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pullbackOrder, replaySymbol, tradeR } from '../../src/stocks/pullbackRule.js';

const params = { maxPullbackBars: 3, tick: 0.01, minRiskPct: 1, maxRiskPct: 10, rewardRisk: 2, maxHoldMinutes: 5 };
const START = Date.parse('2026-12-22T12:00:00Z') / 1000;
// Minute bars from 12:00 UTC: [open, high, low, close], 100,000 shares each.
const bars = (...rows) => rows.map(([o, h, l, c], i) => [START + i * 60, o, h, l, c, 100_000]);
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not ${expected}`);

test('no order while every bar makes a higher high', () => {
  assert.equal(pullbackOrder(bars([5, 5.1, 4.9, 5.1], [5.1, 5.3, 5.05, 5.3]), params), null);
});

test('the first lower high places the order around the pullback', () => {
  const order = pullbackOrder(bars([5, 5.3, 4.9, 5.3], [5.3, 5.25, 5.1, 5.15]), params);
  near(order.trigger, 5.26);
  near(order.stop, 5.09);
  near(order.target, 5.26 + 2 * 0.17);
  assert.equal(order.pullbackBars, 1);
});

test('a longer pullback moves the trigger down and keeps the lowest low as the stop', () => {
  const order = pullbackOrder(bars([5, 5.3, 4.9, 5.3], [5.3, 5.25, 5.1, 5.15], [5.15, 5.2, 5.12, 5.18]), params);
  near(order.trigger, 5.21);
  near(order.stop, 5.09);
  assert.equal(order.pullbackBars, 2);
});

test('a stop too close or too far places no order', () => {
  const series = bars([5, 5.3, 4.9, 5.3], [5.3, 5.25, 5.1, 5.15]);
  assert.equal(pullbackOrder(series, { ...params, minRiskPct: 4 }), null);
  assert.equal(pullbackOrder(series, { ...params, maxRiskPct: 3 }), null);
});

test('a pullback that outlasts the limit, or breaks out with no order resting, ends the rule', () => {
  const long = bars([5, 5.3, 4.9, 5.3], [5.3, 5.25, 5.1, 5.15], [5.15, 5.2, 5.1, 5.15], [5.15, 5.18, 5.1, 5.12], [5.12, 5.15, 5.1, 5.11]);
  assert.deepEqual(pullbackOrder(long, params), { done: true, reason: 'too-long' });
  const missed = bars([5, 5.3, 4.9, 5.3], [5.3, 5.25, 5.1, 5.15], [5.15, 5.4, 5.15, 5.4]);
  assert.deepEqual(pullbackOrder(missed, params), { done: true, reason: 'missed' });
});

// One stock: last close 4.00, so 5.00 is +25%. Listed by the first bar.
const filter = { minGapPct: 10, minVolume: 50_000 };
const window = { fromMs: START * 1000, toMs: (START + 3600) * 1000, sessionStartMs: START * 1000 };
const stock = (...rows) => ({ prevClose: 4, pre: bars(...rows) });
const LISTING = [5, 5.3, 4.9, 5.3];
const PULLBACK = [5.3, 5.25, 5.1, 5.15]; // order: buy 5.26, stop 5.09, target 5.60

test('the order fills in the bar after the one that set it, never in that bar itself', () => {
  const { outcome, trade } = replaySymbol('AAA', stock(LISTING, PULLBACK, [5.2, 5.4, 5.18, 5.35], [5.35, 5.7, 5.3, 5.65]), filter, window, params);
  assert.equal(outcome, 'trade');
  assert.equal(trade.decidedAt, (START + 120) * 1000); // the pullback bar's close
  assert.equal(trade.entryAt, (START + 120) * 1000);   // the next bar's open
  near(trade.entry, 5.26);
  assert.equal(trade.exitKind, 'target');
  near(trade.exit, 5.6);
  near(tradeR(trade), 2);
});

test('a bar that opens above the trigger fills at its open, and the loss is then more than 1 R', () => {
  const { trade } = replaySymbol('AAA', stock(LISTING, PULLBACK, [5.4, 5.45, 5.3, 5.3], [5.3, 5.3, 5, 5.05]), filter, window, params);
  near(trade.entry, 5.4);
  assert.equal(trade.exitKind, 'stop');
  near(trade.exit, 5.09);
  near(tradeR(trade), (5.09 - 5.4) / 0.17);
});

test('stop and target in one bar count as the stop, and a bar that fills and touches the stop is stopped', () => {
  const both = replaySymbol('AAA', stock(LISTING, PULLBACK, [5.2, 5.3, 5.18, 5.28], [5.28, 5.7, 5.05, 5.6]), filter, window, params).trade;
  assert.equal(both.exitKind, 'stop');
  assert.equal(both.stoppedInEntryBar, false);
  const entryBar = replaySymbol('AAA', stock(LISTING, PULLBACK, [5.2, 5.4, 5.05, 5.35]), filter, window, params).trade;
  assert.equal(entryBar.exitKind, 'stop');
  assert.equal(entryBar.stoppedInEntryBar, true);
  near(tradeR(entryBar), -1);
});

test('a bar that opens under the stop sells at that open', () => {
  const { trade } = replaySymbol('AAA', stock(LISTING, PULLBACK, [5.2, 5.3, 5.18, 5.28], [4.9, 4.95, 4.8, 4.85]), filter, window, params);
  assert.equal(trade.exitKind, 'stop');
  near(trade.exit, 4.9);
});

test('neither stop nor target: sold at the close of the bar that ends the holding time', () => {
  const flat = [5.28, 5.32, 5.2, 5.3];
  const { trade } = replaySymbol('AAA', stock(LISTING, PULLBACK, [5.2, 5.3, 5.18, 5.28], flat, flat, flat, flat, [5.3, 5.35, 5.25, 5.33], flat), filter, window, params);
  assert.equal(trade.exitKind, 'time');
  assert.equal(trade.exitAt, trade.entryAt + 5 * 60_000);
  near(trade.exit, 5.3);
});

test('no order rests once the stock has fallen out of the scan, and none is placed after the window', () => {
  // The pullback closes at 4.30 = +7.5%: under the 10% the filter asks for.
  const faded = replaySymbol('AAA', stock(LISTING, [5.3, 5.25, 4.25, 4.3], [4.3, 5.4, 4.3, 5.3]), { ...filter }, window, { ...params, maxRiskPct: 30 });
  assert.equal(faded.outcome, 'missed');
  const late = replaySymbol('AAA', stock(LISTING, PULLBACK, [5.2, 5.4, 5.18, 5.35]), filter, { ...window, toMs: (START + 120) * 1000 }, params);
  assert.equal(late.outcome, 'no-pullback');
});

test('a stock the scan never lists is not replayed, and costs come off both sides', () => {
  assert.equal(replaySymbol('AAA', { prevClose: 5, pre: bars(LISTING, PULLBACK) }, filter, window, params), null);
  const trade = { entry: 5, exit: 5.5, trigger: 5, stop: 4.75 };
  near(tradeR(trade), 2);
  near(tradeR(trade, 1), (5.5 * 0.99 - 5 * 1.01) / 0.25);
});
