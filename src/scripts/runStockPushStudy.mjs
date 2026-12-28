#!/usr/bin/env node
/**
 * The push measurement over stored mornings, split by share count and by how unusual the
 * day's trading is: does a stock with few shares, trading many times its normal volume,
 * go on after a new high where the others do not?
 *
 * Two sets of mornings, never mixed: `explore` (before config.push.checkFrom) is for looking
 * around; `check` (from that day on) is looked at once, for what was written down after the
 * exploration. Every bucket is fixed in config/stocks.js.
 *
 *   node src/scripts/runStockPushStudy.mjs --set explore
 *   node src/scripts/runStockPushStudy.mjs --set check --out <file.json>
 *
 * Needs the files of downloadStockFloat.mjs. Reads disk only.
 */
import fs from 'fs';
import config from '../../config/stocks.js';
import { stocksDataDir, listMornings, readMorning, readJson } from '../stocks/morningStore.js';
import { securityKind } from '../stocks/scanDelayStudy.js';
import { zonedTimeToUtc } from '../stocks/sessionTimes.js';
import { pushEvents, summarize } from '../stocks/pushStudy.js';
import { isDepositary, splitFactors, sharesAsOf, normalDailyDollars, bucketOf } from '../stocks/floatData.js';

const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const set = arg('set');
if (!['explore', 'check'].includes(set)) throw new Error('--set explore or --set check');

const settings = config.push;
const tz = config.session.timeZone;
const filter = config.study.filters.find((entry) => entry.name === settings.filter);
if (!filter) throw new Error(`config.push.filter names no study filter: ${settings.filter}`);

const dir = stocksDataDir();
const assets = readJson(dir, 'assets.json').assets;
const kindOf = new Map(assets.map((asset) => [asset.symbol, securityKind(asset.name)]));
const nameOf = new Map(assets.map((asset) => [asset.symbol, asset.name]));
const shareData = readJson(dir, 'float/shares.json').symbols;
const splits = splitFactors(readJson(dir, 'float/splits.json').actions);
const daily = readJson(dir, 'float/daily.json');
const keep = (symbol) => config.study.kinds.includes(kindOf.get(symbol) ?? 'common');

const dates = listMornings(dir).filter((date) => (set === 'explore' ? date < settings.checkFrom : date >= settings.checkFrom));
const events = [];
const mornings = [];
const skipped = [];
let thin = 0;
for (const date of dates) {
  const morning = readMorning(dir, date);
  if (!morning.complete) {
    skipped.push(`${date} incomplete`);
    continue;
  }
  mornings.push(date);
  const found = pushEvents(morning, {
    filter, keep, settings,
    fromMs: zonedTimeToUtc(date, settings.from, tz),
    toMs: zonedTimeToUtc(date, settings.to, tz),
  });
  thin += found.thin;
  for (const event of found.events) {
    const { symbol } = event;
    // Why a push has no share count, or null when it has one.
    let noShares = null;
    let count = null;
    if (isDepositary(nameOf.get(symbol))) noShares = 'depositary share';
    else if (!shareData[symbol]) noShares = 'no SEC record';
    else if (!shareData[symbol].counts.length) noShares = 'no count in the filings';
    else {
      count = sharesAsOf(shareData[symbol].counts, date, { splits: splits.get(symbol), maxAgeDays: config.float.maxAgeDays });
      if (!count) noShares = 'no count recent enough';
    }
    const normal = normalDailyDollars(daily.symbols[symbol], daily.marketDays, date, {
      days: config.float.normalDays, minDays: config.float.minNormalDays,
    });
    events.push({
      date,
      ...event,
      shares: count?.shares ?? null,
      sharesAgeDays: count?.ageDays ?? null,
      noShares,
      relVol: normal > 0 ? event.dollarsToday / normal : null,
      rotation: count ? event.sharesToday / count.shares : null,
    });
  }
}

const pct = (value) => `${value >= 0 ? '+' : ''}${(value * 100).toFixed(1)}%`;
const signed = (value) => `${value >= 0 ? '+' : ''}${value.toFixed(2)}`;
const mid = settings.marks[1];
const header = `${''.padEnd(30)}${'n'.padStart(6)}  ${`mean after ${settings.marks.join('/')} min`.padEnd(28)}`
  + `${`median ${mid}m`.padStart(11)}${`up ${mid}m`.padStart(8)}${`best/worst ${settings.bestWorstMinutes}m`.padStart(17)}`
  + `${'R'.padStart(7)}${'R by morning (t)'.padStart(19)}${'mornings>0'.padStart(12)}${`ran ${settings.runPct}%+`.padStart(10)}`;

const rows = [];
const out = [];
const say = (text = '') => out.push(text);
function line(label, list) {
  const s = summarize(list, settings);
  rows.push({ label, ...s });
  if (!s.n) return `${label.padEnd(30)}${'0'.padStart(6)}`;
  return label.padEnd(30)
    + String(s.n).padStart(6)
    + `  ${settings.marks.map((mark) => pct(s.mean[mark])).join(' ').padEnd(28)}`
    + pct(s.median[mid]).padStart(11)
    + `${(s.up[mid] * 100).toFixed(0)}%`.padStart(8)
    + `${pct(s.best)}/${pct(s.worst)}`.padStart(17)
    + signed(s.bracketR).padStart(7)
    + `${signed(s.dayMeanR)} (${s.dayT === null ? '–' : s.dayT.toFixed(1)})`.padStart(19)
    + `${s.daysUp} of ${s.days}`.padStart(12)
    + `${(s.ran * 100).toFixed(0)}%`.padStart(10);
}
function split(title, keyOf, names) {
  say();
  say(title);
  for (const name of names) say(line(`  ${name}`, events.filter((event) => keyOf(event) === name)));
}

say(`Pushes on ${mornings.length} mornings (${mornings[0]} .. ${mornings.at(-1)}), the ${set} set. Listing filter ${filter.name},`
  + ` ${settings.from}-${settings.to} New York.`);
say(`A push = the first close at a new high of the day after ${settings.quietMinutes} min without one; bought at the next bar's open.`);
say(`R = one generic trade: stop ${settings.stopPct}%, target ${settings.targetPct}%, sold after ${settings.bracketMinutes} min at the latest; before costs`
  + ` (0.25% per side = ${(0.5 / settings.stopPct).toFixed(3)} R, 0.5% per side = ${(1 / settings.stopPct).toFixed(2)} R).`);
say(`${events.length} pushes; ${thin} more had no bar to buy at.${skipped.length ? ` Skipped: ${skipped.join('; ')}.` : ''}`);

const withShares = events.filter((event) => event.shares !== null);
const withNormal = events.filter((event) => event.relVol !== null);
const reasons = new Map();
for (const event of events) if (event.noShares) reasons.set(event.noShares, (reasons.get(event.noShares) ?? 0) + 1);
say(`Share count (shares outstanding from SEC filings — the float is smaller): ${withShares.length} of ${events.length} pushes`
  + ` (${(withShares.length / events.length * 100).toFixed(0)}%); without: ${[...reasons].map(([why, n]) => `${why} ${n}`).join(', ') || 'none'}.`);
say(`Normal day (average dollars traded, last ${config.float.normalDays} market days): ${withNormal.length} of ${events.length} pushes.`);

say();
say(header);
say(line('all', events));
say(line('with a share count', withShares));
say(line('without', events.filter((event) => event.shares === null)));

split('shares outstanding', (event) => (event.shares === null ? null : bucketOf(event.shares, settings.sharesEdges, settings.sharesNames)),
  settings.sharesNames);
split('traded today up to the push, against a normal whole day',
  (event) => (event.relVol === null ? null : bucketOf(event.relVol, settings.relVolEdges, settings.relVolNames)), settings.relVolNames);
split('shares traded today up to the push, against all shares',
  (event) => (event.rotation === null ? null : bucketOf(event.rotation, settings.rotationEdges, settings.rotationNames)), settings.rotationNames);

const { maxShares, minRelVol } = settings.primary;
const both = events.filter((event) => event.shares !== null && event.relVol !== null);
const isPrimary = (event) => event.shares < maxShares && event.relVol >= minRelVol;
say();
say(`the filter under test: under ${maxShares / 1e6}M shares AND at least ${minRelVol}x a normal day`);
say(line('  passes', both.filter(isPrimary)));
say(line('  fails', both.filter((event) => !isPrimary(event))));
say(line('  passes, before the open', both.filter((event) => isPrimary(event) && event.beforeOpen)));
say(line('  passes, after the open', both.filter((event) => isPrimary(event) && !event.beforeOpen)));
say(line('  passes, first push of day', both.filter((event) => isPrimary(event) && event.first)));

console.log(out.join('\n'));
if (arg('out')) {
  fs.writeFileSync(arg('out'), JSON.stringify({ set, settings, float: config.float, filter, mornings, skipped, thin, rows, events }));
  console.log(`\nWritten: ${arg('out')}`);
}
