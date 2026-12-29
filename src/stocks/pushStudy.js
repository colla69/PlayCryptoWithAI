/**
 * The push measurement: what a stock on the gap scan's list did after it closed a minute bar
 * at a new high of the day — the moment a momentum trader's eye goes to it.
 *
 *   push    a minute bar that closes above every earlier high of the day while the stock
 *           passes the listing filter, after `quietMinutes` without such a close
 *   entry   the open of the next minute bar (the push bar must have closed first)
 *   score   the return after each of `marks` minutes, the best and worst price on the way,
 *           and one generic trade (stop, target, sale at the market after `bracketMinutes`)
 *
 * Forward-looking by design: every score reads the bars AFTER the push. Nothing here may be
 * imported by a scan or a trading decision — the push itself (`passes` on closed bars and
 * the day's high so far) is the only part a live bot could know.
 *
 * Bar = [openTimeSec, open, high, low, close, volume] (see gapScan.js).
 */
import { BAR, BAR_MS, sessionBars, symbolStates, passes } from './gapScan.js';
import { quantile } from './scanDelayStudy.js';

/** The last state known at `timeMs`, or null. `states` ascend by time. */
function stateAt(states, timeMs) {
  let low = 0;
  let high = states.length - 1;
  let found = null;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (states[mid].time <= timeMs) {
      found = states[mid];
      low = mid + 1;
    } else high = mid - 1;
  }
  return found;
}

/**
 * What the price did after an entry at the open of bars[first].
 * A minute bar does not say in which order its prices were met, so the generic trade is read
 * the cautious way: stop and target in one bar count as the stop, and a bar that opens
 * beyond the stop is sold at that open (worse than -1 R). When the bars end before a mark or
 * before the trade is over, the last price seen stands in.
 */
export function scoreEntry(bars, first, settings) {
  const { marks, bestWorstMinutes, runMinutes, stopPct, targetPct, bracketMinutes } = settings;
  const entry = bars[first][BAR.O];
  const entryAt = bars[first][BAR.T] * 1000;
  const stop = stopPct / 100;
  const target = targetPct / 100;
  const horizon = Math.max(runMinutes, bracketMinutes, bestWorstMinutes, ...marks);
  const fwd = {};
  let best = -Infinity;
  let worst = Infinity;
  let bestRun = -Infinity;
  let bracketR = null;
  let timedExit = entry;
  let lastClose = entry;
  for (let j = first; j < bars.length; j++) {
    const bar = bars[j];
    // Minutes from the entry to this bar's close: 1 for the entry bar itself.
    const age = (bar[BAR.T] * 1000 + BAR_MS - entryAt) / BAR_MS;
    for (const mark of marks) if (age > mark && fwd[mark] === undefined) fwd[mark] = lastClose / entry - 1;
    if (age > horizon) break;
    if (age <= bestWorstMinutes) {
      best = Math.max(best, bar[BAR.H] / entry - 1);
      worst = Math.min(worst, bar[BAR.L] / entry - 1);
    }
    if (age <= runMinutes) bestRun = Math.max(bestRun, bar[BAR.H] / entry - 1);
    if (age <= bracketMinutes) {
      if (bracketR === null) {
        if (bar[BAR.L] <= entry * (1 - stop)) bracketR = Math.min(-1, (bar[BAR.O] / entry - 1) / stop);
        else if (bar[BAR.H] >= entry * (1 + target)) bracketR = target / stop;
      }
      timedExit = bar[BAR.C];
    }
    lastClose = bar[BAR.C];
  }
  // The data ended before a mark: the last price seen stands in.
  for (const mark of marks) if (fwd[mark] === undefined) fwd[mark] = lastClose / entry - 1;
  if (bracketR === null) bracketR = (timedExit / entry - 1) / stop;
  return { entry, entryAt, fwd, best, worst, bestRun, bracketR };
}

/**
 * Every push of one stored morning.
 *
 * @param {object} morning a stored morning (morningStore.js)
 * @param {object} p
 * @param {object} p.filter listing filter (gapScan.passes)
 * @param {number} p.fromMs pushes are taken from bars closing in [fromMs, toMs]
 * @param {number} p.toMs
 * @param {(symbol:string)=>boolean} [p.keep] e.g. ordinary shares only
 * @param {object} p.settings config.push
 * @returns {{events: object[], thin: number}} thin = pushes with no bar to buy at
 *   event: { symbol, at (push bar's close, UTC ms), entryAt, entry, gapPct, rank (1 = the
 *   biggest gainer on the list at that minute), first (the stock's first push of the day),
 *   beforeOpen, sharesToday, dollarsToday (traded up to the push), fwd {minutes: return},
 *   best, worst, bestRun, bracketR }
 */
export function pushEvents(morning, { filter, fromMs, toMs, keep = () => true, settings }) {
  const start = morning.session.preOpen;
  const book = [];
  for (const [symbol, entry] of Object.entries(morning.symbols)) {
    if (!keep(symbol)) continue;
    const states = [...symbolStates(entry, start)];
    if (states.some((state) => passes(state, filter))) book.push({ symbol, states, bars: sessionBars(entry, start) });
  }

  const events = [];
  let thin = 0;
  for (const stock of book) {
    const { symbol, bars, states } = stock;
    let high = -Infinity;
    let lastNewHigh = -Infinity;
    let dollars = 0;
    let pushes = 0;
    for (let i = 0; i < bars.length; i++) {
      const bar = bars[i];
      const state = states[i];
      dollars += bar[BAR.C] * bar[BAR.V];
      const newHigh = passes(state, filter) && bar[BAR.C] > high;
      high = Math.max(high, bar[BAR.H]);
      if (!newHigh) continue;
      const quiet = state.time - lastNewHigh >= settings.quietMinutes * BAR_MS;
      lastNewHigh = state.time;
      if (!quiet || state.time < fromMs || state.time > toMs) continue;
      const next = bars[i + 1];
      if (!next || next[BAR.T] * 1000 > state.time + settings.maxEntryGapMinutes * BAR_MS) {
        thin++;
      } else {
        let rank = 1;
        for (const other of book) {
          if (other === stock) continue;
          const seen = stateAt(other.states, state.time);
          if (seen && passes(seen, filter) && seen.gapPct > state.gapPct) rank++;
        }
        events.push({
          symbol,
          at: state.time,
          gapPct: state.gapPct,
          rank,
          first: pushes === 0,
          beforeOpen: state.time <= morning.session.open,
          sharesToday: state.volume,
          dollarsToday: dollars,
          ...scoreEntry(bars, i + 1, settings),
        });
      }
      pushes++;
    }
  }
  return { events, thin };
}

const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;

/**
 * One line of the report. Returns are fractions (0.01 = 1%). The per-morning figures say how
 * much of a result is one busy morning: pushes of the same morning rise and fall together,
 * so a mean over hundreds of pushes can rest on a handful of days.
 *
 * @param {object[]} events pushEvents() events, each with `date` added by the caller
 * @returns {{n:number}|object}
 */
export function summarize(events, settings) {
  if (!events.length) return { n: 0 };
  const perMark = (fn) => Object.fromEntries(settings.marks.map((mark) => [mark, fn(events.map((event) => event.fwd[mark]))]));
  const byDay = new Map();
  for (const event of events) {
    if (!byDay.has(event.date)) byDay.set(event.date, []);
    byDay.get(event.date).push(event.bracketR);
  }
  const dayMeans = [...byDay.values()].map(mean);
  const dayMean = mean(dayMeans);
  const spread = dayMeans.length > 1
    ? Math.sqrt(dayMeans.reduce((sum, value) => sum + (value - dayMean) ** 2, 0) / (dayMeans.length - 1))
    : 0;
  return {
    n: events.length,
    mean: perMark(mean),
    median: perMark((values) => quantile(values, 0.5)),
    up: perMark((values) => values.filter((value) => value > 0).length / values.length),
    best: mean(events.map((event) => event.best)),
    worst: mean(events.map((event) => event.worst)),
    ran: events.filter((event) => event.bestRun >= settings.runPct / 100).length / events.length,
    bracketR: mean(events.map((event) => event.bracketR)),
    days: dayMeans.length,
    daysUp: dayMeans.filter((value) => value > 0).length,
    dayMeanR: dayMean,
    // Mean of the per-morning means in units of its own standard error; null when it cannot be told.
    dayT: spread > 0 ? dayMean / (spread / Math.sqrt(dayMeans.length)) : null,
  };
}
