/**
 * The pre-market gap scan — one copy of the rule, used by the replay over stored mornings
 * and by the live look at today's market.
 *
 * No lookahead: a minute bar stamped t covers [t, t+60s) and is known only once it has
 * closed, so a scan at `asOf` reads bars with t + 60s <= asOf and nothing later. A delayed
 * feed is the same scan reading `asOf - delay`; there is no second code path for it.
 *
 * Stored morning (see morningStore.js):
 *   { date, session: { preOpen, open, close }  (UTC ms),
 *     symbols: { SYM: { prevClose, prevDate, splitRatio?, pre: Bar[], day?: Bar[], iex?: Bar[] } } }
 *   Bar = [openTimeSec, open, high, low, close, volume]
 */

export const BAR_MS = 60_000;
export const BAR = { T: 0, O: 1, H: 2, L: 3, C: 4, V: 5 };

/**
 * The previous close in today's share terms. A split that takes effect this morning changes
 * the share count overnight: a 1-for-9 reverse split turns a $0.27 close into $2.45, and
 * comparing today's price with the unadjusted $0.27 shows a gap of +750% that never happened.
 * `splitRatio` = old shares per new share (9 for that reverse split, 0.1 for a 10-for-1).
 */
export function effectivePrevClose(entry) {
  if (!(entry?.prevClose > 0)) return null;
  return entry.prevClose * (entry.splitRatio ?? 1);
}

/**
 * What the scan knows about one stock after each of its minute bars has closed.
 * Every other function in this module is built on this one.
 *
 * @yields {{ time: number, price: number, volume: number, gapPct: number }} time = bar close, UTC ms
 */
export function* symbolStates(entry, sessionStartMs) {
  const prev = effectivePrevClose(entry);
  if (prev === null) return;
  let volume = 0;
  for (const bar of sessionBars(entry, sessionStartMs)) {
    volume += bar[BAR.V];
    yield {
      time: bar[BAR.T] * 1000 + BAR_MS,
      price: bar[BAR.C],
      volume,
      gapPct: (bar[BAR.C] / prev - 1) * 100,
    };
  }
}

/** Today's minute bars from `sessionStartMs` on, pre-market first: the bars symbolStates() walks, in its order. */
export function sessionBars(entry, sessionStartMs) {
  return [entry.pre, entry.day].flatMap(
    (series) => (series ?? []).filter((bar) => bar[BAR.T] * 1000 >= sessionStartMs),
  );
}

/** One stock as the scan sees it at `asOfMs`, or null if it has not traded yet today. */
export function symbolRow(symbol, entry, asOfMs, sessionStartMs) {
  let last = null;
  for (const state of symbolStates(entry, sessionStartMs)) {
    if (state.time > asOfMs) break;
    last = state;
  }
  return last ? { symbol, ...last } : null;
}

/**
 * Every stock that has traded today, as known at `asOfMs` through a feed `delayMs` late.
 * Unfiltered and unsorted: thresholds are applied by the caller with `passes()`.
 */
export function scanAt(morning, asOfMs, { delayMs = 0 } = {}) {
  const rows = [];
  for (const [symbol, entry] of Object.entries(morning.symbols)) {
    const row = symbolRow(symbol, entry, asOfMs - delayMs, morning.session.preOpen);
    if (row) rows.push(row);
  }
  return rows;
}

/** @param {{minGapPct?:number, minVolume?:number, minPrice?:number, maxPrice?:number}} [filter] */
export function passes(row, { minGapPct = -Infinity, minVolume = 0, minPrice = 0, maxPrice = Infinity } = {}) {
  return row.gapPct >= minGapPct && row.volume >= minVolume && row.price >= minPrice && row.price <= maxPrice;
}

/**
 * The first moment between `fromMs` and `toMs` at which a scan through a feed `delayMs` late
 * lists this stock. `price`, `volume` and `gapPct` are what that scan shows — with a delay
 * they are `delayMs` old at `detectedAt`.
 *
 * @returns {{symbol:string, detectedAt:number, price:number, volume:number, gapPct:number}|null}
 */
export function firstDetection(symbol, entry, filter, { fromMs, toMs, sessionStartMs, delayMs = 0 }) {
  let carried = null; // the state already on screen when the scan starts at fromMs
  let started = false;
  const hit = (state, detectedAt) => ({
    symbol, detectedAt, price: state.price, volume: state.volume, gapPct: state.gapPct,
  });
  for (const state of symbolStates(entry, sessionStartMs)) {
    const visibleAt = state.time + delayMs;
    if (visibleAt > toMs) break;
    if (visibleAt < fromMs) {
      carried = state;
      continue;
    }
    if (!started) {
      started = true;
      if (carried && visibleAt > fromMs && passes(carried, filter)) return hit(carried, fromMs);
    }
    if (passes(state, filter)) return hit(state, visibleAt);
  }
  if (!started && carried && fromMs <= toMs && passes(carried, filter)) return hit(carried, fromMs);
  return null;
}
