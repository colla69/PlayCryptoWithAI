/**
 * The first-pullback rule: a stock the gap scan lists is bought when it breaks out of its
 * first pullback, with the stop under the pullback and a fixed target.
 *
 *   listing    the gap scan lists the stock (gapScan.firstDetection)
 *   pullback   from the first minute bar with a lower high than the bar before it; every
 *              following bar that does not break the previous bar's high belongs to it
 *   order      after each pullback bar: buy stop one tick above that bar's high,
 *              stop-loss one tick under the pullback's low, target = rewardRisk × the risk
 *   one try    a breakout with no order resting, or a pullback longer than maxPullbackBars,
 *              ends the rule for that stock on that day
 *
 * No lookahead: pullbackOrder() reads closed bars only and its order rests for the bars
 * after them. It is the one copy of the decision, written to be called by a live bot after
 * each closed bar exactly as the replay calls it.
 *
 * Fills are the cautious reading of a minute bar, because a bar does not say in which
 * order its prices were met:
 *   - a buy stop fills at the trigger, or at the bar's open when the bar opens above it;
 *   - stop and target in the same bar: the stop counts;
 *   - a bar that fills the order and also touches the stop: stopped, even though the low
 *     may have come before the fill (`stoppedInEntryBar` marks these).
 *
 * Bar = [openTimeSec, open, high, low, close, volume] (see gapScan.js).
 */
import { BAR, BAR_MS, sessionBars, symbolStates, passes, firstDetection } from './gapScan.js';

/**
 * What the rule does after the newest closed bar.
 *
 * @param {number[][]} bars closed bars from the listing bar on, oldest first; no order of
 *   the rule has filled in them
 * @param {{maxPullbackBars:number, tick:number, minRiskPct:number, maxRiskPct:number, rewardRisk:number}} params
 * @returns {{done:true, reason:string} | {trigger:number, stop:number, target:number, riskPct:number, pullbackBars:number} | null}
 *   `done` = the rule is over for this stock today; null = nothing to place after this bar
 */
export function pullbackOrder(bars, params) {
  const { maxPullbackBars, tick, minRiskPct, maxRiskPct, rewardRisk } = params;
  const start = bars.findIndex((bar, i) => i > 0 && bar[BAR.H] < bars[i - 1][BAR.H]);
  if (start < 0) return null; // still running up
  const last = bars.length - 1;
  for (let i = start + 1; i <= last; i++) {
    // The pullback ended in a breakout the rule had no order for (see replaySymbol: a
    // resting order would have filled and this function would not be asked again).
    if (bars[i][BAR.H] >= bars[i - 1][BAR.H] + tick) return { done: true, reason: 'missed' };
  }
  const pullbackBars = last - start + 1;
  if (pullbackBars > maxPullbackBars) return { done: true, reason: 'too-long' };

  const low = Math.min(...bars.slice(start).map((bar) => bar[BAR.L]));
  const trigger = bars[last][BAR.H] + tick;
  const stop = low - tick;
  const riskPct = (trigger - stop) / trigger * 100;
  if (riskPct < minRiskPct || riskPct > maxRiskPct) return null;
  return { trigger, stop, target: trigger + rewardRisk * (trigger - stop), riskPct, pullbackBars };
}

/**
 * One stock on one morning: listing, order, fill and exit. Prices are raw fills — costs are
 * applied afterwards by tradeR().
 *
 * @param {object} entry the stock's stored morning entry
 * @param {object} filter listing filter (gapScan.passes)
 * @param {{fromMs:number, toMs:number, sessionStartMs:number}} window listing and entries
 *   happen in [fromMs, toMs]; an open trade is managed past toMs
 * @param {object} params config.rule
 * @returns {null | {symbol:string, listedAt:number, outcome:string, trade?:object}} null =
 *   never listed; outcome: 'trade' | 'no-pullback' | 'missed' | 'too-long'
 */
export function replaySymbol(symbol, entry, filter, window, params) {
  const { fromMs, toMs, sessionStartMs } = window;
  const detection = firstDetection(symbol, entry, filter, { fromMs, toMs, sessionStartMs });
  if (!detection) return null;

  const bars = sessionBars(entry, sessionStartMs);
  const states = [...symbolStates(entry, sessionStartMs)];
  const closeOf = (i) => states[i].time;
  const listing = states.findLastIndex((state) => state.time <= detection.detectedAt);
  const result = { symbol, listedAt: detection.detectedAt, listedGapPct: detection.gapPct };

  let order = null;
  for (let k = listing + 1; k < bars.length; k++) {
    const bar = bars[k];
    const openMs = bar[BAR.T] * 1000;
    if (openMs >= toMs) break;

    if (order && bar[BAR.H] >= order.trigger) {
      return { ...result, outcome: 'trade', trade: manage(bars, k, order, closeOf(k - 1), params) };
    }
    const decision = pullbackOrder(bars.slice(listing, k + 1), params);
    if (decision?.done) return { ...result, outcome: decision.reason };
    // An order rests only while the stock is still one the scan would list.
    order = decision && closeOf(k) >= fromMs && passes(states[k], filter)
      ? { ...decision, gapPct: states[k].gapPct, volume: states[k].volume }
      : null;
  }
  return { ...result, outcome: 'no-pullback' };
}

/** The fill in bar `k` and what follows it, bar by bar. */
function manage(bars, k, order, decidedAt, { maxHoldMinutes }) {
  const first = bars[k];
  const entryAt = first[BAR.T] * 1000;
  const trade = {
    decidedAt,
    entryAt,
    entry: Math.max(order.trigger, first[BAR.O]),
    trigger: order.trigger,
    stop: order.stop,
    target: order.target,
    riskPct: order.riskPct,
    pullbackBars: order.pullbackBars,
    gapPct: order.gapPct,
    volume: order.volume,
    stoppedInEntryBar: false,
  };
  const exit = (price, at, kind) => ({ ...trade, exit: price, exitAt: at, exitKind: kind });

  if (first[BAR.L] <= order.stop) {
    trade.stoppedInEntryBar = true;
    return exit(order.stop, entryAt + BAR_MS, 'stop');
  }
  if (first[BAR.H] >= order.target) return exit(order.target, entryAt + BAR_MS, 'target');

  const deadline = entryAt + maxHoldMinutes * BAR_MS;
  for (let i = k; i < bars.length; i++) {
    const bar = bars[i];
    const closeMs = bar[BAR.T] * 1000 + BAR_MS;
    if (i > k) {
      if (bar[BAR.O] <= order.stop) return exit(bar[BAR.O], closeMs, 'stop'); // opened through the stop
      if (bar[BAR.L] <= order.stop) return exit(order.stop, closeMs, 'stop');
      if (bar[BAR.H] >= order.target) return exit(order.target, closeMs, 'target');
    }
    if (closeMs >= deadline) return exit(bar[BAR.C], closeMs, 'time');
  }
  const last = bars[bars.length - 1];
  return exit(last[BAR.C], last[BAR.T] * 1000 + BAR_MS, 'data-end');
}

/**
 * A trade's result in units of its planned risk (trigger − stop), after a cost per side.
 * The share count is fixed when the order is placed, so a fill above the trigger loses more
 * than 1 when it is stopped.
 * @param {number} costPct cost per side in % of the price: fee, half the spread, slippage
 */
export function tradeR(trade, costPct = 0) {
  const cost = costPct / 100;
  return (trade.exit * (1 - cost) - trade.entry * (1 + cost)) / (trade.trigger - trade.stop);
}
