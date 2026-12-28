/**
 * Share counts and normal daily trading as known BEFORE a morning: nothing dated on or after
 * the morning may reach the answer, and a split must move the count exactly once.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isDepositary, shareFacts, splitFactors, sharesAsOf, normalDailyDollars, bucketOf,
} from '../../src/stocks/floatData.js';

const cover = (...facts) => [{ splitsAfter: 'end', facts }];

test('shareFacts keeps positive counts once each, oldest filing first', () => {
  const body = { units: { shares: [
    { end: '2026-08-01', filed: '2026-08-10', val: 200 },
    { end: '2026-05-01', filed: '2026-05-10', val: 100 },
    { end: '2026-05-01', filed: '2026-05-10', val: 100 },
    { end: '2026-09-01', filed: '2026-09-10', val: 0 },
  ] } };
  assert.deepEqual(shareFacts(body), [['2026-05-01', '2026-05-10', 100], ['2026-08-01', '2026-08-10', 200]]);
  assert.deepEqual(shareFacts(null), []);
  // An answer whose unit is not a list of facts holds no count and must not stop a download.
  assert.deepEqual(shareFacts({ units: { shares: { end: '2026-05-01', filed: '2026-05-10', val: 5 } } }), []);
  assert.deepEqual(shareFacts({ units: { USD: [{ end: '2026-05-01', filed: '2026-05-10', val: 5 }] } }), []);
});

test('a filing dated on the morning or later is not known yet', () => {
  const lists = cover(['2026-08-01', '2026-08-10', 100], ['2026-11-01', '2026-11-12', 300]);
  assert.equal(sharesAsOf(lists, '2026-11-12').shares, 100);
  assert.equal(sharesAsOf(lists, '2026-11-13').shares, 300);
  assert.equal(sharesAsOf(lists, '2026-08-10'), null);
});

test('the latest period wins over the latest filing, across lists', () => {
  const lists = [
    { splitsAfter: 'end', facts: [['2026-10-30', '2026-11-05', 500]] },
    // An amended report filed later about an older period.
    { splitsAfter: 'filed', facts: [['2026-06-30', '2026-11-20', 400]] },
  ];
  const known = sharesAsOf(lists, '2026-12-01');
  assert.equal(known.shares, 500);
  assert.equal(known.end, '2026-10-30');
  assert.equal(known.ageDays, 32);
});

test('a cover-page count is carried through every split after its day, up to the morning', () => {
  const lists = cover(['2026-08-01', '2026-08-10', 50_000_000]);
  const splits = [
    { exDate: '2026-07-15', factor: 0.5 }, // before the count: already in it
    { exDate: '2026-08-05', factor: 0.02 }, // between the count's day and its filing
    { exDate: '2026-12-01', factor: 0.1 }, // the morning itself
    { exDate: '2026-12-02', factor: 0.1 }, // not happened yet
  ];
  assert.equal(sharesAsOf(lists, '2026-12-01', { splits }).shares, 50_000_000 * 0.02 * 0.1);
});

test('a balance-sheet count already holds a split made before its report went out', () => {
  const lists = [{ splitsAfter: 'filed', facts: [['2026-06-30', '2026-08-10', 1_000_000]] }];
  const splits = [{ exDate: '2026-08-05', factor: 0.02 }, { exDate: '2026-09-01', factor: 0.1 }];
  assert.equal(sharesAsOf(lists, '2026-12-01', { splits }).shares, 100_000);
});

test('a count older than the limit is not used', () => {
  const lists = cover(['2025-01-31', '2025-05-20', 100]);
  assert.equal(sharesAsOf(lists, '2026-12-01', { maxAgeDays: 550 }), null);
  assert.equal(sharesAsOf(lists, '2026-12-01', { maxAgeDays: 700 }).shares, 100);
  assert.equal(sharesAsOf([], '2026-12-01'), null);
  assert.equal(sharesAsOf(undefined, '2026-12-01'), null);
});

test('splitFactors reads reverse and forward splits as new shares per old share', () => {
  const bySymbol = splitFactors({
    reverse_splits: [{ symbol: 'AAA', ex_date: '2026-12-09', new_rate: 1, old_rate: 50 }],
    forward_splits: [{ symbol: 'AAA', ex_date: '2026-10-01', new_rate: 10, old_rate: 1 }, { symbol: 'BBB', ex_date: '2026-10-01', new_rate: 0, old_rate: 1 }],
  });
  assert.deepEqual(bySymbol.get('AAA'), [{ exDate: '2026-12-09', factor: 0.02 }, { exDate: '2026-10-01', factor: 10 }]);
  assert.equal(bySymbol.has('BBB'), false);
});

const marketDays = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-07', '2026-12-08'];

test('a normal day is averaged over market days before the morning only', () => {
  const rows = [
    ['2026-12-01', 1000, 2], ['2026-12-02', 1000, 2], ['2026-12-03', 1000, 2], ['2026-12-04', 1000, 2],
    ['2026-12-07', 9_000_000, 5], // the morning itself: must not count
    ['2026-12-08', 9_000_000, 5],
  ];
  assert.equal(normalDailyDollars(rows, marketDays, '2026-12-07', { days: 20, minDays: 3 }), 2000);
  // Only the last two days before the morning.
  assert.equal(normalDailyDollars(rows, marketDays, '2026-12-07', { days: 2, minDays: 1 }), 2000);
});

test('a market day without a bar counts as a day without a trade', () => {
  const rows = [['2026-12-01', 1000, 2], ['2026-12-04', 3000, 2]];
  assert.equal(normalDailyDollars(rows, marketDays, '2026-12-07', { days: 20, minDays: 3 }), 8000 / 4);
});

test('days before the first stored bar are not counted, and too few days give no answer', () => {
  const rows = [['2026-12-03', 1000, 2], ['2026-12-04', 3000, 2]];
  assert.equal(normalDailyDollars(rows, marketDays, '2026-12-07', { days: 20, minDays: 2 }), 4000);
  assert.equal(normalDailyDollars(rows, marketDays, '2026-12-07', { days: 20, minDays: 3 }), null);
  assert.equal(normalDailyDollars(undefined, marketDays, '2026-12-07', { days: 20, minDays: 1 }), null);
  assert.equal(normalDailyDollars([['2026-12-07', 1000, 2]], marketDays, '2026-12-07', { days: 20, minDays: 1 }), null);
});

test('bucketOf puts a value on an edge into the upper bucket', () => {
  const names = ['small', 'middle', 'large'];
  assert.equal(bucketOf(4.9, [5, 20], names), 'small');
  assert.equal(bucketOf(5, [5, 20], names), 'middle');
  assert.equal(bucketOf(20, [5, 20], names), 'large');
});

test('depositary shares are told apart by the asset name', () => {
  assert.equal(isDepositary('Jiuzi Holdings Inc. American Depositary Shares'), true);
  assert.equal(isDepositary('Microbot Medical Inc. Common Stock'), false);
  assert.equal(isDepositary(undefined), false);
});
