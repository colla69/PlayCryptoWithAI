#!/usr/bin/env node
/**
 * Do headlines name the morning's movers before the gap scan lists them? Measured on stored
 * mornings (downloadStockMornings.mjs) and stored headlines: Alpaca's news
 * (downloadStockNews.mjs), press releases (downloadStockPress.mjs) or SEC filings
 * (downloadStockFilings.mjs) — a filing counts as a headline from the moment EDGAR made it public.
 *
 * For every stock the scan lists before the open, the first headline since the previous close
 * is placed against the live listing and the 15-minute-late listing. No strategy and no
 * profit figure — this prices a source of names, nothing else.
 *
 *   node src/scripts/runStockNewsLead.mjs [--source alpaca|press|filings] [--forms 8-K,6-K]
 *                                         [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--lag-min N] [--out file.json]
 *   --source    one source, or several joined by a comma (press,filings): their headlines are
 *               read as one stream.
 *   --forms     SEC forms that count; filings of any other form are left out. Headlines of the
 *               other sources are not touched by it.
 *   --lag-min   minutes between a headline's stamp and a bot having read it; every headline
 *               counts that much later. 0 = the stamp itself.
 */
import fs from 'fs';
import config from '../../config/stocks.js';
import { stocksDataDir, listMornings, readMorning, readJson } from '../stocks/morningStore.js';
import { SOURCES, readNewsRange } from '../stocks/newsStore.js';
import { BAR_MS } from '../stocks/gapScan.js';
import { measureDetection, securityKind, quantile } from '../stocks/scanDelayStudy.js';
import { headlineTimes, headlineTiming, hintList } from '../stocks/newsLeadStudy.js';
import { zonedClock } from '../stocks/sessionTimes.js';

const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

const { delayMinutes, filters, kinds } = config.study;
const delayMs = delayMinutes * BAR_MS;
const sourceName = arg('source') ?? 'alpaca';
const sources = sourceName.split(',').map((name) => {
  if (!SOURCES[name]) throw new Error(`--source must be one or more of: ${Object.keys(SOURCES).join(', ')}`);
  return SOURCES[name];
});
const forms = arg('forms')?.split(',');
const lagMinutes = Number(arg('lag-min') ?? 0);
if (!(lagMinutes >= 0)) throw new Error('--lag-min must be a number of minutes, 0 or more');
const lagMs = lagMinutes * BAR_MS;
const dir = stocksDataDir();
const kindOf = new Map(readJson(dir, 'assets.json').assets.map((asset) => [asset.symbol, securityKind(asset.name)]));
const isKept = (symbol) => kinds.includes(kindOf.get(symbol));
const stored = listMornings(dir);
const dates = stored.filter((date) => (!arg('from') || date >= arg('from')) && (!arg('to') || date <= arg('to')));

const tz = config.session.timeZone;
const TIME_BUCKETS = ['04:00', '07:00', '08:00', '09:00', '09:15']; // New York, bucket starts
const bucketOf = (ms) => TIME_BUCKETS.findLast((start) => zonedClock(ms, tz) >= start) ?? TIME_BUCKETS[0];
const KINDS = ['overnight', 'before', 'between', 'after', 'none'];

const results = filters.map((filter) => ({ filter, rows: [], hintShare: [] }));
const hintSizes = [];
const minuteOfHour = new Array(60).fill(0);
let headlines = 0;
let untagged = 0;
let foreign = 0;
let mornings = 0;
let prevClose = null;

for (const date of stored) {
  const morning = readMorning(dir, date);
  const { session } = morning;
  // Headlines count from the close before this morning; half a day back for the first one.
  const sinceMs = prevClose ?? session.preOpen - 12 * 3_600_000;
  prevClose = session.close;
  if (!dates.includes(date) || !morning.complete) continue;
  mornings++;

  // A headline counts from the moment a bot has read it: its stamp plus the lag.
  const items = sources
    .flatMap((source) => readNewsRange(dir, sinceMs - lagMs, session.close - lagMs, source))
    .filter((item) => !forms || item.form === undefined || forms.includes(item.form))
    .map((item) => (lagMs ? { ...item, t: item.t + lagMs } : item))
    .sort((a, b) => a.t - b.t);
  const beforeOpen = items.filter((item) => item.t < session.open);
  headlines += beforeOpen.length;
  for (const item of beforeOpen) {
    minuteOfHour[new Date(item.t).getUTCMinutes()]++;
    if (!item.symbols.length) untagged++;
    else if (!item.symbols.some((symbol) => kindOf.has(symbol))) foreign++;
  }
  const times = headlineTimes(items);
  const hinted = hintList(times, sinceMs, session.open, isKept);
  hintSizes.push(hinted.size);

  for (const result of results) {
    let listed = 0;
    for (const [symbol, entry] of Object.entries(morning.symbols)) {
      if (!kinds.includes(kindOf.get(symbol) ?? 'common')) continue;
      const detection = measureDetection(symbol, entry, session, result.filter, { delayMs });
      if (!detection) continue;
      const timing = headlineTiming(times.get(symbol), detection, {
        sinceMs, preOpenMs: session.preOpen, untilMs: session.close,
      });
      if (hinted.has(symbol)) listed++;
      result.rows.push({
        date, symbol, liveAt: detection.liveAt, lateAt: detection.lateAt, gapPct: detection.gapPct,
        bucket: bucketOf(detection.liveAt), ...timing,
      });
    }
    result.hintShare.push(hinted.size ? listed / hinted.size : 0);
  }
}

const pct = (part, whole) => (whole ? `${(100 * part / whole).toFixed(0)}%` : '-');
const num = (value, digits = 0) => (value === null || value === undefined ? '-' : value.toFixed(digits));
const quant = (list, key, q) => num(quantile(list.map((row) => row[key]).filter((v) => v !== undefined), q));

console.log(`source: ${sourceName}${forms ? ` (SEC forms ${forms.join(', ')})` : ''} | headline read ${lagMinutes} min after its stamp`);
console.log(`${mornings} mornings ${dates[0] ?? '-'} .. ${dates.at(-1) ?? '-'} | late feed ${delayMinutes} min | kinds kept: ${kinds.join(', ')}`);
console.log(`headlines between the previous close and the open: ${headlines} (${num(headlines / (mornings || 1))} a morning); `
  + `${pct(untagged, headlines)} carry no symbol, ${pct(foreign, headlines)} a symbol outside our list`);
const onBatch = minuteOfHour.reduce((sum, n, minute) => sum + ([0, 1, 2, 3, 4, 30, 31, 32, 33, 34].includes(minute) ? n : 0), 0);
console.log(`headline stamps in the five minutes after each full and half hour: ${pct(onBatch, headlines)} (17% if spread evenly)`);
console.log(`names with a headline since the previous close, at the open (${kinds.join(', ')} in our list): `
  + `median ${num(quantile(hintSizes, 0.5))}, range ${Math.min(...hintSizes)}-${Math.max(...hintSizes)}`);

const summary = [];
for (const result of results) {
  const { rows } = result;
  const of = (kind, list = rows) => list.filter((row) => row.kind === kind);
  const early = rows.filter((row) => row.kind === 'overnight' || row.kind === 'before');
  console.log(`\n=== ${result.filter.name} ===`);
  console.log(`stocks listed before the open: ${rows.length}`);
  console.log('first headline since the previous close, against the listing:');
  console.log(`  before the pre-market opened:                       ${pct(of('overnight').length, rows.length)}`);
  console.log(`  in the pre-market, ahead of the live listing:       ${pct(of('before').length, rows.length)}`
    + `   out for a median ${quant(of('before'), 'leadMinutes', 0.5)} min (quartiles ${quant(of('before'), 'leadMinutes', 0.25)}-${quant(of('before'), 'leadMinutes', 0.75)})`);
  console.log(`  after the live listing, before the late feed shows: ${pct(of('between').length, rows.length)}`
    + `   median ${quant(of('between'), 'gainMinutes', 0.5)} of ${delayMinutes} min won back`);
  console.log(`  only after the late feed showed the stock:          ${pct(of('after').length, rows.length)}`);
  console.log(`  no headline that day:                               ${pct(of('none').length, rows.length)}`);
  console.log(`  => a headline was out before the live listing for ${pct(early.length, rows.length)}`);
  console.log('by time of the live listing (New York):');
  for (const start of TIME_BUCKETS) {
    const inBucket = rows.filter((row) => row.bucket === start);
    console.log(`  from ${start}: ${String(inBucket.length).padStart(4)} stocks   `
      + KINDS.map((kind) => `${kind} ${pct(of(kind, inBucket).length, inBucket.length)}`).join('  '));
  }
  console.log(`of the names with a headline, the scan lists before the open: median ${num(100 * (quantile(result.hintShare, 0.5) ?? 0), 1)}%`);
  summary.push({ filter: result.filter, rows, hintShare: result.hintShare });
}

if (arg('out')) {
  fs.writeFileSync(arg('out'), JSON.stringify({
    ranAt: new Date().toISOString(), source: sourceName, forms: forms ?? null, lagMinutes, dates, delayMinutes, kinds, headlines, untagged, foreign, minuteOfHour, hintSizes, summary,
  }));
  console.log(`\nSaved ${arg('out')}`);
}
