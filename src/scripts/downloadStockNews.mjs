#!/usr/bin/env node
/**
 * Downloads news headlines from Alpaca into <stocks data>/news, one file per UTC day.
 * Read-only market data — no orders. Headlines only: time, tagged symbols, text, link.
 *
 *   node src/scripts/downloadStockNews.mjs                 # the days the stored mornings need, up to today
 *   node src/scripts/downloadStockNews.mjs --from 2026-09-25 --to 2026-12-28
 *   --force   download again days that are already stored complete
 */
import 'dotenv/config';
import { createAlpacaData } from '../stocks/alpacaData.js';
import { stocksDataDir, listMornings } from '../stocks/morningStore.js';
import { compactNews, writeNewsDay, hasCompleteNewsDay, utcDay } from '../stocks/newsStore.js';
import { addDays } from '../stocks/sessionTimes.js';

const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const force = args.includes('--force');

const dir = stocksDataDir();
const mornings = listMornings(dir);
// A morning's headlines start at the close before it; four days back covers a holiday weekend.
const from = arg('from') ?? (mornings.length ? addDays(mornings[0], -4) : undefined);
const to = arg('to') ?? utcDay(Date.now());
if (!from) {
  console.log('No stored morning and no --from: nothing to download.');
  process.exit(0);
}

const client = createAlpacaData();
let done = 0;
let kept = 0;
let total = 0;
for (let day = from; day <= to; day = addDays(day, 1)) {
  total++;
  if (!force && hasCompleteNewsDay(dir, day)) {
    kept++;
    continue;
  }
  const callsBefore = client.stats.calls;
  const items = (await client.getNews({ start: `${day}T00:00:00Z`, end: `${day}T23:59:59Z` })).map(compactNews);
  writeNewsDay(dir, day, items, Date.now());
  done++;
  console.log(`${day}: ${items.length} headlines, ${new Set(items.flatMap((item) => item.symbols)).size} symbols, `
    + `${client.stats.calls - callsBefore} calls`);
}
console.log(`Done: ${done} downloaded, ${kept} already stored, ${total} days ${from} .. ${to}, `
  + `${client.stats.calls} calls, ${client.stats.retries} retries.`);
