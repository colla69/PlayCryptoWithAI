#!/usr/bin/env node
/**
 * A live look at today's gap scan. Builds today's morning with the same buildMorning() and
 * reads it with the same gapScan rule as the replay over stored mornings, so what is checked
 * here by eye is the code the measurements run on. Read-only market data — no orders.
 *
 * On the free plan the all-exchange prices are 15 minutes old; the single-exchange (IEX)
 * price printed beside them is live, where that exchange has traded the stock at all.
 *
 * Each run is saved under <stocks data folder>/scans/ with its timestamp, to be compared
 * later with another scanner's list for the same minute.
 *
 *   node src/scripts/stockScanNow.mjs [--top 20] [--filter "gap>=10% vol>=50k"]
 */
import 'dotenv/config';
import config from '../../config/stocks.js';
import { createAlpacaData } from '../stocks/alpacaData.js';
import { buildMorning, buildUniverse, splitRatiosFor } from '../stocks/morningBuilder.js';
import { stocksDataDir, writeJson } from '../stocks/morningStore.js';
import { scanAt, passes, BAR, BAR_MS } from '../stocks/gapScan.js';
import { securityKind } from '../stocks/scanDelayStudy.js';
import { zonedDate, zonedClock } from '../stocks/sessionTimes.js';

const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const top = Number(arg('top') ?? 20);
const filterName = arg('filter') ?? config.study.liveFilter;
const filter = config.study.filters.find((f) => f.name === filterName);
if (!filter) {
  console.error(`Unknown filter "${filterName}". Known: ${config.study.filters.map((f) => f.name).join(' | ')}`);
  process.exit(1);
}

const tz = config.session.timeZone;
const client = createAlpacaData();
const nowMs = Date.now();
const today = zonedDate(nowMs, tz);

const [calendarDay] = (await client.getCalendar(today, today)).filter((day) => day.date === today);
if (!calendarDay) {
  console.log(`${today}: no US trading session today.`);
  process.exit(0);
}

const active = await client.getAssets('active');
const names = new Map(active.map((asset) => [asset.symbol, asset.name]));
const actions = await client.getCorporateActions({ types: ['reverse_split', 'forward_split'], start: today, end: today });
const morning = await buildMorning({
  client, calendarDay, universe: buildUniverse(active), splitRatios: splitRatiosFor(actions, today), nowMs,
});

// The stored bars end where the plan's feed ends, so reading "as of now" is the delayed scan.
const all = scanAt(morning, nowMs);
const dataThrough = all.reduce((max, row) => Math.max(max, row.time), 0);
const rows = all
  .filter((row) => passes(row, filter))
  .map((row) => {
    const entry = morning.symbols[row.symbol];
    const lastIex = entry.iex?.at(-1);
    return {
      ...row,
      name: names.get(row.symbol) ?? '',
      kind: securityKind(names.get(row.symbol)),
      prevClose: entry.prevClose,
      splitRatio: entry.splitRatio,
      iexPrice: lastIex ? lastIex[BAR.C] : null,
      iexAgeMinutes: lastIex ? Math.round((nowMs - (lastIex[BAR.T] * 1000 + BAR_MS)) / BAR_MS) : null,
    };
  })
  .sort((a, b) => b.gapPct - a.gapPct);
const kept = rows.filter((row) => config.study.kinds.includes(row.kind));

const stamp = new Date(nowMs).toISOString().slice(0, 16).replace(':', '');
const file = writeJson(stocksDataDir(), `scans/${stamp}Z.json`, {
  takenAt: new Date(nowMs).toISOString(), date: today, dataThrough: dataThrough ? new Date(dataThrough).toISOString() : null,
  session: morning.session, filter, kinds: config.study.kinds, tradedToday: all.length, rows,
});

const clock = (ms) => zonedClock(ms, tz);
console.log(`${today} ${clock(nowMs)} New York | all-exchange data through ${dataThrough ? clock(dataThrough) : '-'} `
  + `| ${all.length} stocks traded today | filter ${filter.name}`);
console.log(`${kept.length} pass (${rows.length - kept.length} more are not ordinary shares: `
  + `${[...new Set(rows.filter((row) => !kept.includes(row)).map((row) => row.kind))].join(', ') || 'none'})`);
console.log('');
console.log(['SYMBOL'.padEnd(7), 'GAP %'.padStart(8), 'PRICE'.padStart(9), 'VOLUME'.padStart(12), 'LIVE (IEX)'.padStart(18), ' NAME'].join(' '));
for (const row of kept.slice(0, top)) {
  const live = row.iexPrice === null ? 'no trade' : `${row.iexPrice.toFixed(2)} ${row.iexAgeMinutes}m ago`;
  console.log([
    row.symbol.padEnd(7),
    row.gapPct.toFixed(1).padStart(8),
    row.price.toFixed(2).padStart(9),
    row.volume.toLocaleString('en-US').padStart(12),
    live.padStart(18),
    ` ${row.name.slice(0, 48)}${row.splitRatio ? ` [split ${row.splitRatio}]` : ''}`,
  ].join(' '));
}
console.log('');
console.log(`Saved ${file} (${client.stats.calls} calls, ${((Date.now() - nowMs) / 1000).toFixed(1)} s)`);
