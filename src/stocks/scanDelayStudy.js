/**
 * Measurements on stored mornings: what a 15-minute-late feed costs the gap scan, and how
 * much of a scanned stock's trading the free single-exchange feed (IEX) shows.
 *
 * Unlike gapScan.js this module looks FORWARD from a detection on purpose — it measures what
 * happened in the minutes the delayed scan could not see. Nothing here may be imported by a
 * scan or a trading decision.
 */
import { BAR, BAR_MS, firstDetection, symbolRow, passes } from './gapScan.js';

/**
 * Highest high and lowest low over the bars that open at or after `fromMs` and have closed
 * by `toMs`. `highAt` is the open time of the bar that printed the high.
 */
export function extremes(entry, fromMs, toMs) {
  let high = -Infinity;
  let low = Infinity;
  let highAt = null;
  for (const series of [entry.pre, entry.day]) {
    for (const bar of series ?? []) {
      const openMs = bar[BAR.T] * 1000;
      if (openMs < fromMs || openMs + BAR_MS > toMs) continue;
      if (bar[BAR.H] > high) {
        high = bar[BAR.H];
        highAt = openMs;
      }
      if (bar[BAR.L] < low) low = bar[BAR.L];
    }
  }
  return highAt === null ? null : { high, low, highAt };
}

/**
 * One stock on one morning: when the real-time scan lists it, when the delayed scan does,
 * and what happened in between. Null if the real-time scan never lists it before the open.
 *
 * @param {object} session { preOpen, open, close } UTC ms
 * @param {object} filter  see gapScan.passes
 * @param {{fromMs?:number, delayMs:number}} options
 */
export function measureDetection(symbol, entry, session, filter, { fromMs = session.preOpen, delayMs }) {
  const base = { fromMs, sessionStartMs: session.preOpen };
  const live = firstDetection(symbol, entry, filter, { ...base, toMs: session.open });
  if (!live) return null;
  // The delayed scan keeps running after the open: a stock that qualifies at 9:25 shows at 9:40.
  const late = firstDetection(symbol, entry, filter, { ...base, toMs: session.open + delayMs, delayMs });
  const afterOpen = late.detectedAt > session.open;

  const result = {
    symbol,
    liveAt: live.detectedAt,
    lateAt: late.detectedAt,
    lagMinutes: (late.detectedAt - live.detectedAt) / BAR_MS,
    gapPct: live.gapPct,
    livePrice: live.price,
    shownPrice: late.price,
    afterOpen,
    // Minute bars after the open are stored for candidates only. Without them the real price
    // at a post-open moment is unknown; say so instead of reading a stale pre-market bar.
    missingDayBars: entry.day === undefined,
  };
  if (afterOpen && result.missingDayBars) return result;

  const real = symbolRow(symbol, entry, late.detectedAt, session.preOpen);
  result.realPrice = real.price;
  result.driftPct = (real.price / late.price - 1) * 100;
  result.stillPasses = passes(real, filter);

  const blind = extremes(entry, live.detectedAt, late.detectedAt);
  result.tradedInBlindWindow = blind !== null;
  result.blindHighPct = blind ? (blind.high / live.price - 1) * 100 : 0;
  result.blindLowPct = blind ? (blind.low / live.price - 1) * 100 : 0;

  if (!result.missingDayBars) {
    const restLive = extremes(entry, live.detectedAt, session.close);
    const restLate = extremes(entry, late.detectedAt, session.close);
    if (restLive) {
      result.upsideLivePct = (restLive.high / live.price - 1) * 100;
      result.upsideLatePct = restLate ? Math.max(0, (restLate.high / real.price - 1) * 100) : 0;
      result.peakedBeforeShown = restLive.highAt < late.detectedAt;
    }
  }
  return result;
}

const countBars = (bars, fromMs, toMs) => (bars ?? [])
  .filter((bar) => bar[BAR.T] * 1000 >= fromMs && bar[BAR.T] * 1000 < toMs).length;

const sumVolume = (bars, fromMs, toMs) => (bars ?? [])
  .filter((bar) => bar[BAR.T] * 1000 >= fromMs && bar[BAR.T] * 1000 < toMs)
  .reduce((sum, bar) => sum + bar[BAR.V], 0);

/**
 * How much of one detected stock the single-exchange feed shows. Null when the IEX bars
 * were not downloaded for it (not a candidate).
 */
export function iexCoverage(entry, session, detection, { openingMinutes = 30, freshMinutes = 5 } = {}) {
  if (entry.iex === undefined) return null;
  const { preOpen, open } = session;
  const sipPre = countBars(entry.pre, preOpen, open);
  const iexPre = countBars(entry.iex, preOpen, open);
  const sipPreVolume = sumVolume(entry.pre, preOpen, open);
  const openingEnd = open + openingMinutes * BAR_MS;

  // The newest IEX trade the bot would hold at the moment the delayed scan shows the stock.
  let lastIex = null;
  for (const bar of entry.iex) {
    if (bar[BAR.T] * 1000 + BAR_MS > detection.lateAt) break;
    lastIex = bar;
  }
  const iexAgeMinutes = lastIex ? (detection.lateAt - (lastIex[BAR.T] * 1000 + BAR_MS)) / BAR_MS : null;

  const coverage = {
    noIexBeforeOpen: iexPre === 0,
    preMinuteShare: sipPre ? iexPre / sipPre : null,
    preVolumeShare: sipPreVolume ? sumVolume(entry.iex, preOpen, open) / sipPreVolume : null,
    iexFreshWhenShown: iexAgeMinutes !== null && iexAgeMinutes <= freshMinutes,
    iexAgeMinutes,
  };
  if (lastIex && detection.realPrice) {
    coverage.iexPriceErrorPct = Math.abs(lastIex[BAR.C] / detection.realPrice - 1) * 100;
  }
  if (entry.day !== undefined) {
    const sipOpening = countBars(entry.day, open, openingEnd);
    coverage.openingMinuteShare = sipOpening ? countBars(entry.iex, open, openingEnd) / sipOpening : null;
  }
  return coverage;
}

/**
 * What kind of security a listing is, from its name — the symbol list has no type field.
 * Rough on purpose: it only has to keep funds, warrants, units, rights and preferreds out
 * of a scan meant for ordinary shares.
 */
export function securityKind(name = '') {
  if (/\bwarrants?\b/i.test(name)) return 'warrant';
  if (/\bunits?\b/i.test(name)) return 'unit';
  if (/\brights?\b/i.test(name)) return 'right';
  // "American Depositary Shares" are ordinary foreign shares; other depositary shares are
  // slices of a preferred.
  if (/preferred/i.test(name) || (/depositary/i.test(name) && !/american/i.test(name))) return 'preferred';
  if (/\bETFs?\b|\bETNs?\b|\bfund\b|\bindex\b|\b[1-5]x\b/i.test(name)) return 'fund';
  if (/\bnotes?\b|debentures?|\bbonds?\b/i.test(name)) return 'debt';
  return 'common';
}

/** Linear-interpolated quantile of an unsorted list; null for an empty one. */
export function quantile(values, q) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * q;
  const lower = Math.floor(pos);
  const upper = Math.ceil(pos);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (pos - lower);
}
