/**
 * Builds one morning from Alpaca: last closes, splits taking effect that day, every stock's
 * pre-market minute bars, and — for stocks that reach the candidate floor before the open —
 * the rest of the day plus the single-exchange (IEX) bars.
 *
 * The same function builds a past morning for the replay and today's morning for the live
 * look, so both read data shaped by one piece of code. For today the all-exchange feed stops
 * 15 minutes before now on the free plan; requests are cut there instead of failing.
 */
import config from '../../config/stocks.js';
import { symbolStates, passes } from './gapScan.js';
import { compactBar } from './morningStore.js';
import { zonedTimeToUtc, zonedDate, addDays } from './sessionTimes.js';

const MINUTE = 60_000;

/**
 * Letters, with dot-separated suffixes (BRK.B, XYZ.WS). The inactive list also carries
 * placeholder ids with digits (H024400) that the bars endpoint rejects.
 */
const VALID_SYMBOL = /^[A-Z]+(\.[A-Z]+)*$/;

/**
 * The symbols to ask for. OTC is left out; inactive symbols are kept, because a stock
 * delisted since the morning being rebuilt still traded on it.
 */
export function buildUniverse(activeAssets, inactiveAssets = []) {
  const symbols = new Set();
  for (const asset of [...activeAssets, ...inactiveAssets]) {
    if (asset.exchange !== 'OTC' && VALID_SYMBOL.test(asset.symbol)) symbols.add(asset.symbol);
  }
  return [...symbols].sort();
}

/** UTC ms of the session edges for one calendar row ({date, open, close, session_open}). */
export function sessionOf(calendarDay, settings = config.session) {
  const tz = settings.timeZone;
  return {
    preOpen: zonedTimeToUtc(calendarDay.date, calendarDay.session_open ?? settings.preMarketOpen, tz),
    open: zonedTimeToUtc(calendarDay.date, calendarDay.open ?? settings.open, tz),
    close: zonedTimeToUtc(calendarDay.date, calendarDay.close ?? settings.close, tz),
  };
}

/**
 * Each symbol's last regular-session close before `date`, unadjusted.
 * @returns {Promise<Record<string, {close:number, date:string}>>}
 */
export async function loadPrevCloses({ client, symbols, date, settings = config }) {
  const { bars } = await client.getBars({
    symbols,
    timeframe: '1Day',
    start: addDays(date, -settings.download.prevCloseLookbackDays),
    end: addDays(date, -1),
    adjustment: 'raw',
  });
  const prev = {};
  for (const [symbol, list] of Object.entries(bars)) {
    for (const bar of list) {
      const barDate = zonedDate(Date.parse(bar.t), settings.session.timeZone);
      if (barDate < date && (!prev[symbol] || barDate > prev[symbol].date)) {
        prev[symbol] = { close: bar.c, date: barDate };
      }
    }
  }
  return prev;
}

/**
 * Old shares per new share for every split with this ex-date.
 * @param {Record<string, object[]>} actions from getCorporateActions
 * @returns {Record<string, number>}
 */
export function splitRatiosFor(actions, date) {
  const ratios = {};
  for (const list of [actions.reverse_splits, actions.forward_splits]) {
    for (const split of list ?? []) {
      if (split.ex_date === date && split.old_rate > 0 && split.new_rate > 0) {
        ratios[split.symbol] = (ratios[split.symbol] ?? 1) * (split.old_rate / split.new_rate);
      }
    }
  }
  return ratios;
}

/**
 * @param {object} p
 * @param {ReturnType<import('./alpacaData.js').createAlpacaData>} p.client
 * @param {{date:string, open:string, close:string, session_open?:string}} p.calendarDay
 * @param {string[]} p.universe
 * @param {Record<string, number>} [p.splitRatios] for this date
 * @param {number} [p.nowMs]
 * @param {boolean} [p.withCandidates] fetch after-open and IEX bars for candidates
 */
export async function buildMorning({
  client, calendarDay, universe, splitRatios = {}, nowMs = Date.now(), withCandidates = true, settings = config,
}) {
  const { date } = calendarDay;
  const session = sessionOf(calendarDay, settings.session);
  // Newest all-exchange bar the plan serves. One extra minute so a request never races the limit.
  const sipLimit = nowMs - (settings.alpaca.historyDelayMinutes + 1) * MINUTE;
  const sipEnd = (endMs) => (endMs <= sipLimit ? endMs : undefined); // undefined = API serves what it may

  const prevCloses = await loadPrevCloses({ client, symbols: universe, date, settings });
  const traded = Object.keys(prevCloses);

  const symbols = {};
  if (session.preOpen < sipLimit) {
    const { bars } = await client.getBars({
      symbols: traded, timeframe: '1Min', start: session.preOpen, end: sipEnd(session.open - MINUTE),
    });
    for (const [symbol, list] of Object.entries(bars)) {
      const pre = list.map(compactBar).filter((bar) => bar[0] * 1000 < session.open);
      if (!pre.length) continue;
      symbols[symbol] = { prevClose: prevCloses[symbol].close, prevDate: prevCloses[symbol].date, pre };
      if (splitRatios[symbol]) symbols[symbol].splitRatio = splitRatios[symbol];
    }
  }

  const candidates = Object.keys(symbols).filter((symbol) => {
    for (const state of symbolStates(symbols[symbol], session.preOpen)) {
      if (passes(state, settings.download.candidateFloor)) return true;
    }
    return false;
  });

  if (withCandidates && candidates.length) {
    if (session.open < sipLimit) {
      const { bars } = await client.getBars({
        symbols: candidates, timeframe: '1Min', start: session.open, end: sipEnd(session.close - MINUTE),
      });
      for (const symbol of candidates) {
        symbols[symbol].day = (bars[symbol] ?? []).map(compactBar).filter((bar) => bar[0] * 1000 < session.close);
      }
    }
    const iexEnd = Math.min(session.close - MINUTE, nowMs);
    if (session.preOpen < iexEnd) {
      const { bars } = await client.getBars({
        symbols: candidates, timeframe: '1Min', start: session.preOpen, end: iexEnd, feed: settings.alpaca.liveFeed,
      });
      for (const symbol of candidates) {
        symbols[symbol].iex = (bars[symbol] ?? []).map(compactBar).filter((bar) => bar[0] * 1000 < session.close);
      }
    }
  }

  return {
    date,
    builtAt: new Date(nowMs).toISOString(),
    // False while the day is still running: bars stop at the feed limit, not at the close.
    complete: session.close <= sipLimit,
    session,
    candidateFloor: settings.download.candidateFloor,
    universeSize: universe.length,
    tradedRecently: traded.length,
    candidates,
    symbols,
  };
}
