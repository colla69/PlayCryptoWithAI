#!/usr/bin/env node
/**
 * What a 15-minute-late price feed costs the pre-market gap scan, measured on stored
 * mornings (downloadStockMornings.mjs), and how much of a scanned stock the free
 * single-exchange feed (IEX) shows.
 *
 * Every morning is replayed twice through the same scan rule (gapScan.js): once seeing each
 * minute bar as it closes, once seeing it `delayMinutes` later. No strategy and no profit
 * figure — this prices the data, nothing else.
 *
 *   node src/scripts/runStockScanDelay.mjs [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--out file.json]
 */
import fs from 'fs';
import config from '../../config/stocks.js';
import { stocksDataDir, listMornings, readMorning, readJson } from '../stocks/morningStore.js';
import { BAR_MS, scanAt, passes } from '../stocks/gapScan.js';
import { measureDetection, iexCoverage, securityKind, quantile } from '../stocks/scanDelayStudy.js';
import { zonedClock } from '../stocks/sessionTimes.js';

const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

const { delayMinutes, filters, kinds, iexFreshMinutes } = config.study;
const delayMs = delayMinutes * BAR_MS;
const floor = config.download.candidateFloor;
for (const filter of filters) {
  // Below the floor, bars after the open were never downloaded and the numbers would be holes.
  if (filter.minGapPct < floor.minGapPct || filter.minVolume < floor.minVolume) {
    throw new Error(`Filter "${filter.name}" is below the download floor ${JSON.stringify(floor)}`);
  }
}

const dir = stocksDataDir();
const kindOf = new Map(readJson(dir, 'assets.json').assets.map((asset) => [asset.symbol, securityKind(asset.name)]));
const dates = listMornings(dir).filter((date) => (!arg('from') || date >= arg('from')) && (!arg('to') || date <= arg('to')));

const tz = config.session.timeZone;
const TIME_BUCKETS = ['04:00', '07:00', '08:00', '09:00', '09:15']; // New York, bucket starts
const bucketOf = (ms) => TIME_BUCKETS.findLast((start) => zonedClock(ms, tz) >= start) ?? TIME_BUCKETS[0];

const results = filters.map((filter) => ({
  filter, mornings: 0, perMorning: [], detections: [], coverage: [], excludedKinds: {}, topOverlap: [], unknownAfterOpen: 0,
}));
let skipped = 0;

for (const date of dates) {
  const morning = readMorning(dir, date);
  if (!morning.complete) {
    skipped++;
    continue;
  }
  const { session } = morning;
  const atOpen = scanAt(morning, session.open);
  const atOpenDelayed = scanAt(morning, session.open, { delayMs });

  for (const result of results) {
    const { filter } = result;
    result.mornings++;
    let count = 0;
    for (const [symbol, entry] of Object.entries(morning.symbols)) {
      const kind = kindOf.get(symbol) ?? 'common';
      const detection = measureDetection(symbol, entry, session, filter, { delayMs });
      if (!detection) continue;
      if (!kinds.includes(kind)) {
        result.excludedKinds[kind] = (result.excludedKinds[kind] ?? 0) + 1;
        continue;
      }
      count++;
      detection.date = date;
      result.detections.push(detection);
      if (detection.realPrice === undefined) result.unknownAfterOpen++;
      const coverage = iexCoverage(entry, session, detection, { freshMinutes: iexFreshMinutes });
      if (coverage) result.coverage.push(coverage);
    }
    result.perMorning.push(count);

    // The ten biggest gaps at the open: the live list against the list 15 minutes old.
    const topTen = (rows) => rows
      .filter((row) => kinds.includes(kindOf.get(row.symbol) ?? 'common') && passes(row, filter))
      .sort((a, b) => b.gapPct - a.gapPct).slice(0, 10).map((row) => row.symbol);
    const live = topTen(atOpen);
    if (live.length) {
      const late = new Set(topTen(atOpenDelayed));
      result.topOverlap.push(live.filter((symbol) => late.has(symbol)).length / live.length);
    }
  }
}

const pct = (part, whole) => (whole ? `${(100 * part / whole).toFixed(0)}%` : '-');
const num = (value, digits = 1) => (value === null || value === undefined ? '-' : value.toFixed(digits));
const share = (list, test) => pct(list.filter(test).length, list.length);
const values = (list, key) => list.map((item) => item[key]).filter((value) => value !== undefined && value !== null);
const q = (list, key, quant, digits) => num(quantile(values(list, key), quant), digits);
const mean = (list) => (list.length ? list.reduce((sum, value) => sum + value, 0) / list.length : null);

console.log(`${results[0]?.mornings ?? 0} mornings ${dates[0] ?? '-'} .. ${dates.at(-1) ?? '-'}`
  + `${skipped ? ` (${skipped} unfinished skipped)` : ''} | feed delay ${delayMinutes} min | kinds kept: ${kinds.join(', ')}`);

const summary = [];
for (const result of results) {
  const d = result.detections;
  const known = d.filter((item) => item.realPrice !== undefined);
  const withDay = d.filter((item) => item.upsideLivePct !== undefined);
  const c = result.coverage;
  const buckets = TIME_BUCKETS.map((start) => `${start} ${share(d, (item) => bucketOf(item.liveAt) === start)}`).join('  ');

  console.log(`\n=== ${result.filter.name} ===`);
  console.log(`stocks listed before the open: ${d.length} (median ${num(quantile(result.perMorning, 0.5), 0)} a morning, `
    + `range ${Math.min(...result.perMorning)}-${Math.max(...result.perMorning)}); left out as not ordinary shares: `
    + `${Object.entries(result.excludedKinds).map(([kind, n]) => `${n} ${kind}`).join(', ') || 'none'}`);
  console.log(`first listed (New York time, live feed):  ${buckets}`);
  console.log(`shown only after the open with the late feed: ${share(d, (item) => item.afterOpen)}`);
  console.log(`price move while unseen (real price when shown vs price shown), ${known.length} stocks:`);
  console.log(`  median ${q(known, 'driftPct', 0.5)}%   10th pct ${q(known, 'driftPct', 0.1)}%   90th pct ${q(known, 'driftPct', 0.9)}%`
    + `   moved more than 5%: ${share(known, (item) => Math.abs(item.driftPct) > 5)}   more than 10%: ${share(known, (item) => Math.abs(item.driftPct) > 10)}`);
  console.log(`  highest price in the unseen window vs the live listing price: median +${q(known, 'blindHighPct', 0.5)}%   90th pct +${q(known, 'blindHighPct', 0.9)}%`);
  console.log(`  no longer passing the filter when shown: ${share(known, (item) => !item.stillPasses)}`);
  console.log(`  the day's high was already behind it when shown: ${share(withDay, (item) => item.peakedBeforeShown)} of ${withDay.length}`);
  console.log(`  room up to the day's high: median +${q(withDay, 'upsideLivePct', 0.5)}% from the live listing, +${q(withDay, 'upsideLatePct', 0.5)}% from the late one`);
  console.log(`top-10 list at the open, late feed vs live: ${num(100 * (mean(result.topOverlap) ?? 0), 0)}% the same names on average`);
  console.log(`single-exchange (IEX) view of these stocks, ${c.length} stocks:`);
  console.log(`  no IEX trade at all before the open: ${share(c, (item) => item.noIexBeforeOpen)}`);
  console.log(`  a live IEX price (<= ${iexFreshMinutes} min old) at the moment the late scan shows the stock: ${share(c, (item) => item.iexFreshWhenShown)}`);
  console.log(`  minutes with an IEX trade vs minutes with any trade: before the open median ${num(100 * (quantile(values(c, 'preMinuteShare'), 0.5) ?? 0), 0)}%, `
    + `first 30 min after the open median ${num(100 * (quantile(values(c, 'openingMinuteShare'), 0.5) ?? 0), 0)}%`);
  console.log(`  IEX share of pre-market volume: median ${num(100 * (quantile(values(c, 'preVolumeShare'), 0.5) ?? 0), 1)}%`);
  console.log(`  last IEX price vs real price when shown: median ${q(c, 'iexPriceErrorPct', 0.5)}% off, 90th pct ${q(c, 'iexPriceErrorPct', 0.9)}% off`);
  if (result.unknownAfterOpen) console.log(`  (${result.unknownAfterOpen} stocks had no stored bars after the open and are left out of the price figures)`);

  summary.push({
    filter: result.filter, mornings: result.mornings, detections: d.length, perMorning: result.perMorning,
    excludedKinds: result.excludedKinds, rows: d, coverage: c, topOverlap: result.topOverlap,
  });
}

if (arg('out')) {
  fs.writeFileSync(arg('out'), JSON.stringify({ ranAt: new Date().toISOString(), dates, delayMinutes, kinds, summary }));
  console.log(`\nSaved ${arg('out')}`);
}
