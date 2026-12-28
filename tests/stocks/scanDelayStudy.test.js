/**
 * The delay measurements, on mornings small enough to check by hand.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BAR_MS } from '../../src/stocks/gapScan.js';
import {
  extremes, measureDetection, iexCoverage, securityKind, quantile,
} from '../../src/stocks/scanDelayStudy.js';

const PRE_OPEN = Date.UTC(2026, 11, 22, 9, 0); // 04:00 New York
const OPEN = Date.UTC(2026, 11, 22, 14, 30);
const CLOSE = Date.UTC(2026, 11, 22, 21, 0);
const session = { preOpen: PRE_OPEN, open: OPEN, close: CLOSE };
const at = (minute) => PRE_OPEN + minute * BAR_MS;
const bar = (minute, close, volume, high = close, low = close) => [at(minute) / 1000, close, high, low, close, volume];
const filter = { minGapPct: 10, minVolume: 50000 };
const delayMs = 15 * BAR_MS;
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

test('extremes reads only bars inside the window that have closed', () => {
  const entry = { pre: [bar(0, 5, 1, 9, 1), bar(10, 5, 1, 6, 4), bar(20, 5, 1, 7, 3), bar(30, 5, 1, 99, 0.1)] };
  assert.deepEqual(extremes(entry, at(10), at(21)), { high: 7, low: 3, highAt: at(20) });
  assert.deepEqual(extremes(entry, at(10), at(20)), { high: 6, low: 4, highAt: at(10) });
  assert.equal(extremes(entry, at(11), at(20)), null);
});

test('a stock that ran during the blind 15 minutes', () => {
  const entry = {
    prevClose: 2,
    pre: [
      bar(60, 2.4, 60000),            // listed live at 05:01 at 2.40 (+20%)
      bar(65, 3.0, 5000, 3.3, 2.5),   // runs to 3.30 unseen
      bar(70, 2.8, 5000),             // real price when the delayed scan shows 2.40
      bar(100, 2.6, 5000),
    ],
    day: [bar(335, 2.7, 9000, 2.9, 2.5)],
  };
  const m = measureDetection('RUN', entry, session, filter, { delayMs });
  assert.equal(m.liveAt, at(61));
  assert.equal(m.lateAt, at(76));
  assert.equal(m.lagMinutes, 15);
  assert.equal(m.afterOpen, false);
  assert.equal(m.shownPrice, 2.4);
  assert.equal(m.realPrice, 2.8);
  near(m.driftPct, (2.8 / 2.4 - 1) * 100);
  near(m.blindHighPct, (3.3 / 2.4 - 1) * 100);
  near(m.blindLowPct, (2.5 / 2.4 - 1) * 100);
  assert.equal(m.stillPasses, true);
  assert.equal(m.peakedBeforeShown, true); // 3.30 was the high of the day
  near(m.upsideLivePct, (3.3 / 2.4 - 1) * 100);
  near(m.upsideLatePct, (2.9 / 2.8 - 1) * 100);
});

test('a stock that fell back out of the filter before it was shown', () => {
  const entry = { prevClose: 2, pre: [bar(60, 2.4, 60000), bar(70, 2.1, 5000)], day: [] };
  const m = measureDetection('FADE', entry, session, filter, { delayMs });
  assert.equal(m.stillPasses, false);
  near(m.driftPct, (2.1 / 2.4 - 1) * 100);
});

test('a stock that never passes before the open is not measured', () => {
  const entry = { prevClose: 2, pre: [bar(60, 2.1, 60000)], day: [bar(331, 3, 1e6)] };
  assert.equal(measureDetection('NOPE', entry, session, filter, { delayMs }), null);
});

test('qualifying in the last 15 minutes means being shown after the open', () => {
  const pre = [bar(325, 2.4, 60000)]; // listed live at 09:26, shown at 09:41
  const withDay = measureDetection('LATE', { prevClose: 2, pre, day: [bar(332, 3, 1000), bar(345, 5, 1000)] },
    session, filter, { delayMs });
  assert.equal(withDay.afterOpen, true);
  assert.equal(withDay.lateAt, at(341));
  assert.equal(withDay.realPrice, 3); // the 09:45 bar has not closed at 09:41

  // No bars after the open were stored: the real price is unknown, not the last pre-market one.
  const withoutDay = measureDetection('LATE', { prevClose: 2, pre }, session, filter, { delayMs });
  assert.equal(withoutDay.missingDayBars, true);
  assert.equal(withoutDay.realPrice, undefined);
  assert.equal(withoutDay.driftPct, undefined);
});

test('single-exchange coverage of a detected stock', () => {
  const entry = {
    prevClose: 2,
    pre: [bar(60, 2.4, 60000), bar(61, 2.5, 20000), bar(70, 2.8, 20000), bar(74, 2.8, 0)],
    day: [bar(330, 3, 1000), bar(331, 3, 1000), bar(340, 3, 1000), bar(365, 3, 1000)],
    iex: [bar(61, 2.52, 1000), bar(72, 2.66, 1000), bar(330, 3, 100), bar(400, 3, 100)],
  };
  const detection = measureDetection('X', entry, session, filter, { delayMs });
  const c = iexCoverage(entry, session, detection);
  assert.equal(c.noIexBeforeOpen, false);
  assert.equal(c.preMinuteShare, 2 / 4);
  assert.equal(c.preVolumeShare, 2000 / 100000);
  assert.equal(c.iexAgeMinutes, 3); // shown at 05:16, last IEX bar closed 05:13
  assert.equal(c.iexFreshWhenShown, true);
  near(c.iexPriceErrorPct, Math.abs(2.66 / 2.8 - 1) * 100);
  assert.equal(c.openingMinuteShare, 1 / 3); // 09:30-10:00: three all-exchange bars, one IEX
});

test('a stock the single exchange never traded before the open', () => {
  const entry = { prevClose: 2, pre: [bar(60, 2.4, 60000)], day: [], iex: [] };
  const detection = measureDetection('X', entry, session, filter, { delayMs });
  const c = iexCoverage(entry, session, detection);
  assert.equal(c.noIexBeforeOpen, true);
  assert.equal(c.iexFreshWhenShown, false);
  assert.equal(c.iexAgeMinutes, null);
  assert.equal(iexCoverage({ prevClose: 2, pre: entry.pre }, session, detection), null);
});

test('securityKind sorts listings by name', () => {
  const kinds = {
    'Apple Inc. Common Stock': 'common',
    'WeRide Inc. American Depositary Shares': 'common',
    'SIMPPLE LTD. Ordinary Shares': 'common',
    'United Airlines Holdings, Inc. Common Stock': 'common',
    'Microsoft Artificial Intelligence Acquisition Corp. Warrant': 'warrant',
    'APEX Tech Acquisition Inc. Units': 'unit',
    'Some Acquisition Corp. Rights': 'right',
    'Goldman Sachs Group, Inc. (The) Depositary shares': 'preferred',
    'CEDAR REALTY TRUST, INC. 7.25% Series B Cumulative Redeemable Preferred Stock': 'preferred',
    'GraniteShares 2x Long NVDA Daily ETF': 'fund',
    'iPath Select MLP ETN': 'fund',
    'CION Investment Corporation 7.50% Notes due 2031': 'debt',
  };
  for (const [name, kind] of Object.entries(kinds)) assert.equal(securityKind(name), kind, name);
  assert.equal(securityKind(undefined), 'common');
});

test('quantile interpolates and survives an empty list', () => {
  assert.equal(quantile([], 0.5), null);
  assert.equal(quantile([3, 1, 2], 0.5), 2);
  assert.equal(quantile([1, 2, 3, 4], 0.5), 2.5);
  assert.equal(quantile([1, 2, 3, 4], 1), 4);
});
