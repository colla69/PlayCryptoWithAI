#!/usr/bin/env node
/**
 * Downloads stock mornings from Alpaca into the stocks data folder (STOCKS_DATA_DIR,
 * default <repo>/stocks-data): for every US stock that traded before the open, its last
 * close and pre-market minute bars; for stocks that reach the candidate floor, the rest of
 * the day and the single-exchange (IEX) bars as well. Read-only market data — no orders.
 *
 *   node src/scripts/downloadStockMornings.mjs --days 62            # last 62 finished trading days
 *   node src/scripts/downloadStockMornings.mjs --from 2026-09-28 --to 2026-12-24
 *   --force   download again dates that are already stored
 */
import 'dotenv/config';
import config from '../../config/stocks.js';
import { createAlpacaData } from '../stocks/alpacaData.js';
import { buildMorning, buildUniverse, sessionOf, splitRatiosFor } from '../stocks/morningBuilder.js';
import { stocksDataDir, writeMorning, hasMorning, writeJson } from '../stocks/morningStore.js';
import { zonedDate, addDays } from '../stocks/sessionTimes.js';

const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const force = args.includes('--force');
const MINUTE = 60_000;

const dir = stocksDataDir();
const client = createAlpacaData();
const nowMs = Date.now();
const today = zonedDate(nowMs, config.session.timeZone);

const days = Number(arg('days') ?? 62);
const to = arg('to') ?? today;
// Enough calendar days to contain `days` trading days when only --days is given.
const from = arg('from') ?? addDays(to, -Math.ceil(days * 1.6) - 10);

const sipLimit = nowMs - (config.alpaca.historyDelayMinutes + 1) * MINUTE;
let calendar = (await client.getCalendar(from, to))
  .filter((day) => sessionOf(day).close <= sipLimit); // finished days only
if (!arg('from')) calendar = calendar.slice(-days);
if (!calendar.length) {
  console.log('No finished trading day in that range.');
  process.exit(0);
}
const first = calendar[0].date;
const last = calendar.at(-1).date;

const [active, inactive] = await Promise.all([client.getAssets('active'), client.getAssets('inactive')]);
const universe = buildUniverse(active, inactive);
const inUniverse = new Set(universe);
writeJson(dir, 'assets.json', {
  downloadedAt: new Date(nowMs).toISOString(),
  assets: [...active, ...inactive]
    .filter((asset) => inUniverse.has(asset.symbol))
    .map(({ symbol, name, exchange, status }) => ({ symbol, name, exchange, status })),
});

const actions = await client.getCorporateActions({ types: ['reverse_split', 'forward_split'], start: first, end: last });
writeJson(dir, 'splits.json', { downloadedAt: new Date(nowMs).toISOString(), from: first, to: last, actions });

console.log(`${calendar.length} trading days ${first} .. ${last} | ${universe.length} symbols | data folder ${dir}`);

let done = 0;
for (const calendarDay of calendar) {
  if (!force && hasMorning(dir, calendarDay.date)) continue;
  const t0 = Date.now();
  const callsBefore = client.stats.calls;
  const morning = await buildMorning({
    client, calendarDay, universe, splitRatios: splitRatiosFor(actions, calendarDay.date), nowMs: Date.now(),
  });
  writeMorning(dir, morning);
  done++;
  const entries = Object.values(morning.symbols);
  const count = (key) => entries.reduce((sum, entry) => sum + (entry[key]?.length ?? 0), 0);
  console.log(`${morning.date}: ${entries.length} stocks traded before the open, ${morning.candidates.length} candidates, `
    + `bars pre ${count('pre')} / day ${count('day')} / iex ${count('iex')}, `
    + `${entries.filter((entry) => entry.splitRatio).length} splits, `
    + `${client.stats.calls - callsBefore} calls, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}
console.log(`Done: ${done} downloaded, ${calendar.length - done} already stored, ${client.stats.calls} calls, ${client.stats.retries} retries.`);
