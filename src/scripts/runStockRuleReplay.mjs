#!/usr/bin/env node
/**
 * The first-pullback rule (pullbackRule.js) replayed over the stored mornings
 * (downloadStockMornings.mjs), minute bar by minute bar, each bar seen only once it has
 * closed.
 *
 * What it can and cannot say:
 *   - it assumes a live price feed: the stock is listed the moment its bar closes;
 *   - results are in R = the planned risk of a trade, so they hold for any account size;
 *   - minute bars carry no bid/ask: the cost per side is replayed at several levels;
 *   - bars after the open exist only for stocks that reached the download floor before the
 *     open, so a stock that starts moving after 09:30 is not in the replay.
 *
 *   node src/scripts/runStockRuleReplay.mjs [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--out file.json]
 */
import fs from 'fs';
import config from '../../config/stocks.js';
import { stocksDataDir, listMornings, readMorning, readJson } from '../stocks/morningStore.js';
import { SOURCES, readNewsRange } from '../stocks/newsStore.js';
import { headlineTimes } from '../stocks/newsLeadStudy.js';
import { securityKind, quantile } from '../stocks/scanDelayStudy.js';
import { zonedTimeToUtc, zonedClock } from '../stocks/sessionTimes.js';
import { replaySymbol, tradeR } from '../stocks/pullbackRule.js';

const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

const rule = config.rule;
const tz = config.session.timeZone;
const costs = rule.costPctPerSide;
const midCost = costs[Math.floor(costs.length / 2)];
const filters = rule.filters.map((name) => {
  const filter = config.study.filters.find((candidate) => candidate.name === name);
  if (!filter) throw new Error(`rule.filters names "${name}", which study.filters does not define`);
  return filter;
});

const dir = stocksDataDir();
const kindOf = new Map(readJson(dir, 'assets.json').assets.map((asset) => [asset.symbol, securityKind(asset.name)]));
const dates = listMornings(dir).filter((date) => (!arg('from') || date >= arg('from')) && (!arg('to') || date <= arg('to')));

const results = filters.map((filter) => ({ filter, mornings: [], outcomes: {}, trades: [] }));
const skipped = [];
let prevClose = null;

for (const date of dates) {
  const morning = readMorning(dir, date);
  const { session } = morning;
  const sinceMs = prevClose ?? session.preOpen - 12 * 3_600_000;
  prevClose = session.close;
  if (!morning.complete) {
    skipped.push(`${date} (morning incomplete)`);
    continue;
  }
  let press;
  try {
    press = headlineTimes(readNewsRange(dir, sinceMs, session.close, SOURCES.press));
  } catch (err) {
    skipped.push(`${date} (${err.message})`);
    continue;
  }
  const window = {
    fromMs: zonedTimeToUtc(date, rule.from, tz),
    toMs: zonedTimeToUtc(date, rule.to, tz),
    sessionStartMs: session.preOpen,
  };

  for (const result of results) {
    result.mornings.push(date);
    for (const [symbol, entry] of Object.entries(morning.symbols)) {
      if (!config.study.kinds.includes(kindOf.get(symbol) ?? 'common')) continue;
      const replay = replaySymbol(symbol, entry, result.filter, window, rule);
      if (!replay) continue;
      result.outcomes[replay.outcome] = (result.outcomes[replay.outcome] ?? 0) + 1;
      if (!replay.trade) continue;
      const { trade } = replay;
      result.trades.push({
        date,
        symbol,
        listedAt: replay.listedAt,
        ...trade,
        // A release counts only if it was out before the order was placed.
        press: (press.get(symbol) ?? []).some((t) => t >= sinceMs && t < trade.decidedAt),
        beforeOpen: trade.entryAt < session.open,
        r: costs.map((cost) => tradeR(trade, cost)),
      });
    }
  }
}

const fmt = (value, digits = 2) => (value === null || Number.isNaN(value) ? '   –' : value.toFixed(digits));
const signed = (value) => (value === null || Number.isNaN(value) ? '    –' : `${value >= 0 ? '+' : ''}${value.toFixed(2)}`);
const mean = (values) => (values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : null);

function line(label, trades) {
  const mid = costs.indexOf(midCost);
  const wins = trades.filter((trade) => trade.r[mid] > 0).length;
  return [
    label.padEnd(30),
    String(trades.length).padStart(6),
    (trades.length ? `${(wins / trades.length * 100).toFixed(0)}%` : '–').padStart(6),
    ...costs.map((_, i) => signed(mean(trades.map((trade) => trade.r[i]))).padStart(8)),
    signed(trades.reduce((sum, trade) => sum + trade.r[mid], 0)).padStart(10),
  ].join(' ');
}

/** Deepest fall of the running total, trades in the order they closed. */
function drawdown(trades, costIndex) {
  let total = 0;
  let peak = 0;
  let worst = 0;
  for (const trade of [...trades].sort((a, b) => a.exitAt - b.exitAt)) {
    total += trade.r[costIndex];
    peak = Math.max(peak, total);
    worst = Math.min(worst, total - peak);
  }
  return worst;
}

const out = [];
const say = (text = '') => out.push(text);

say(`First-pullback rule, replayed on ${results[0].mornings.length} mornings`
  + ` (${results[0].mornings[0]} .. ${results[0].mornings.at(-1)}), entries ${rule.from}-${rule.to} New York.`);
say(`Stop under the pullback, target ${rule.rewardRisk}x the risk, risk ${rule.minRiskPct}-${rule.maxRiskPct}% of the price,`
  + ` sold after ${rule.maxHoldMinutes} min at the latest. R = the planned risk of one trade.`);
if (skipped.length) say(`Skipped: ${skipped.join('; ')}`);

for (const result of results) {
  const { trades, mornings } = result;
  const mid = costs.indexOf(midCost);
  const listed = Object.values(result.outcomes).reduce((sum, n) => sum + n, 0);
  const half = mornings[Math.floor(mornings.length * 2 / 3)];
  const perDay = mornings.map((date) => trades.filter((trade) => trade.date === date));
  const dayTotals = perDay.map((list) => list.reduce((sum, trade) => sum + trade.r[mid], 0));
  const exits = (kind) => trades.filter((trade) => trade.exitKind === kind).length;

  say();
  say(`== ${result.filter.name} ==`);
  say(`Listed ${listed}: bought ${result.outcomes.trade ?? 0}, no pullback in time ${result.outcomes['no-pullback'] ?? 0},`
    + ` breakout without an order ${result.outcomes.missed ?? 0}, pullback too long ${result.outcomes['too-long'] ?? 0}.`);
  say(`${''.padEnd(30)} trades   wins ${costs.map((cost) => `R@${cost}%`.padStart(8)).join(' ')} ${`sum@${midCost}%`.padStart(10)}`);
  say(line('all', trades));
  say(line('with a press release', trades.filter((trade) => trade.press)));
  say(line('without', trades.filter((trade) => !trade.press)));
  say(line('bought before the open', trades.filter((trade) => trade.beforeOpen)));
  say(line('bought after the open', trades.filter((trade) => !trade.beforeOpen)));
  say(line(`mornings before ${half}`, trades.filter((trade) => trade.date < half)));
  say(line(`mornings from ${half}`, trades.filter((trade) => trade.date >= half)));
  say(`Exits: stop ${exits('stop')} (${trades.filter((trade) => trade.stoppedInEntryBar).length} in the bar that filled the order),`
    + ` target ${exits('target')}, time ${exits('time')}, data ended ${exits('data-end')}.`);
  say(`Per trade: risk median ${fmt(quantile(trades.map((trade) => trade.riskPct), 0.5), 1)}% of the price,`
    + ` held median ${fmt(quantile(trades.map((trade) => (trade.exitAt - trade.entryAt) / 60_000), 0.5), 0)} min.`);
  say(`Per morning at ${midCost}% cost: trades median ${fmt(quantile(perDay.map((list) => list.length), 0.5), 0)}`
    + ` (most ${Math.max(...perDay.map((list) => list.length))}), result median ${signed(quantile(dayTotals, 0.5))} R,`
    + ` worst ${signed(Math.min(...dayTotals))} R, best ${signed(Math.max(...dayTotals))} R,`
    + ` mornings above zero ${dayTotals.filter((total) => total > 0).length} of ${mornings.length}.`);
  say(`Deepest fall of the running total at ${midCost}% cost: ${signed(drawdown(trades, mid))} R.`);
  const byHour = new Map();
  for (const trade of trades) {
    const hour = `${zonedClock(trade.entryAt, tz).slice(0, 2)}:00`;
    if (!byHour.has(hour)) byHour.set(hour, []);
    byHour.get(hour).push(trade);
  }
  for (const hour of [...byHour.keys()].sort()) say(line(`  bought ${hour} hour`, byHour.get(hour)));
}

console.log(out.join('\n'));
if (arg('out')) {
  fs.writeFileSync(arg('out'), JSON.stringify({
    rule, costs, skipped,
    results: results.map(({ filter, mornings, outcomes, trades }) => ({ filter, mornings, outcomes, trades })),
  }));
  console.log(`\nWritten: ${arg('out')}`);
}
