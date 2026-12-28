/**
 * Does a headline name a stock before the gap scan lists it? Measured on stored mornings
 * (morningStore.js) and stored headlines (newsStore.js).
 *
 * The question behind it: the free all-exchange prices are 15 minutes late. If headlines name
 * the movers first, a bot could check a live price for those few names only instead of
 * needing a live view of the whole market.
 *
 * Like scanDelayStudy.js this is a measurement and looks forward on purpose. Nothing here may
 * be imported by a scan or a trading decision.
 */
import { BAR_MS } from './gapScan.js';

/**
 * symbol -> creation times (UTC ms, ascending) of the headlines tagged with it.
 * @param {{t:number, symbols:string[]}[]} items oldest first
 */
export function headlineTimes(items) {
  const times = new Map();
  for (const item of items) {
    for (const symbol of item.symbols) {
      if (!times.has(symbol)) times.set(symbol, []);
      times.get(symbol).push(item.t);
    }
  }
  return times;
}

/**
 * Where a stock's first headline since `sinceMs` falls against its listing by the scan.
 *
 *   overnight  before the pre-market opens — the name is known before the scan can start
 *   before     in the pre-market, ahead of the live listing
 *   between    after the live listing, before the late feed shows the stock
 *   after      later than the late feed, up to `untilMs`
 *   none       no headline in [sinceMs, untilMs)
 *
 * `leadMinutes` is how long the headline was out before the live listing. `gainMinutes` is
 * how much earlier than the late feed a bot lists the stock if it checks a live price for
 * every name with a headline: it cannot list before the price qualifies (liveAt) or before
 * the headline exists.
 *
 * @param {number[]|undefined} times ascending, from headlineTimes()
 * @param {{liveAt:number, lateAt:number}} detection from scanDelayStudy.measureDetection
 * @param {{sinceMs:number, preOpenMs:number, untilMs:number}} window
 */
export function headlineTiming(times, detection, { sinceMs, preOpenMs, untilMs }) {
  const headlineAt = (times ?? []).find((t) => t >= sinceMs && t < untilMs);
  if (headlineAt === undefined) return { kind: 'none', gainMinutes: 0 };
  const { liveAt, lateAt } = detection;
  const result = { headlineAt };
  if (headlineAt >= lateAt) return { ...result, kind: 'after', gainMinutes: 0 };
  result.gainMinutes = (lateAt - Math.max(headlineAt, liveAt)) / BAR_MS;
  if (headlineAt >= liveAt) return { ...result, kind: 'between' };
  result.leadMinutes = (liveAt - headlineAt) / BAR_MS;
  return { ...result, kind: headlineAt < preOpenMs ? 'overnight' : 'before' };
}

/**
 * The names a headline has pointed at by `asOfMs`: every symbol with a headline in
 * [sinceMs, asOfMs) that `keep` accepts.
 * @param {Map<string, number[]>} times from headlineTimes()
 * @param {(symbol:string)=>boolean} [keep]
 * @returns {Set<string>}
 */
export function hintList(times, sinceMs, asOfMs, keep = () => true) {
  const names = new Set();
  for (const [symbol, list] of times) {
    if (keep(symbol) && list.some((t) => t >= sinceMs && t < asOfMs)) names.add(symbol);
  }
  return names;
}
