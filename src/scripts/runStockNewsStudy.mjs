#!/usr/bin/env node
/**
 * The news measurement over stored mornings: does a stock whose press release a language
 * model grades as a strong good surprise go up after the release, where the others do not?
 *
 * The grader sees a number, the symbol and the headline — no price, no time. The headlines
 * are handed out in shuffled files and the answers read back in:
 *
 *   node src/scripts/runStockNewsStudy.mjs --export <folder>           # batch-NN.txt to grade
 *   node src/scripts/runStockNewsStudy.mjs --import <folder> --model <name>   # batch-NN.grades.txt
 *
 * Two sets of mornings, never mixed: `explore` (before config.news.checkFrom) is for looking
 * around; `check` (from that day on) is looked at once, for what was written down first.
 *
 *   node src/scripts/runStockNewsStudy.mjs --set explore
 *   node src/scripts/runStockNewsStudy.mjs --set check --out <file.json>
 *
 * Reads disk only. Needs the press archive (downloadStockPress.mjs) for every stored morning.
 */
import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import config from '../../config/stocks.js';
import { stocksDataDir, listMornings, readMorning, readJson, writeJson } from '../stocks/morningStore.js';
import { readNewsRange, SOURCES } from '../stocks/newsStore.js';
import { securityKind } from '../stocks/scanDelayStudy.js';
import { zonedTimeToUtc } from '../stocks/sessionTimes.js';
import { releaseEvents } from '../stocks/newsReaction.js';
import { reportHeader, reportLine } from '../stocks/studyReport.js';
import { bucketOf } from '../stocks/floatData.js';
import { GRADES, CATEGORIES, parseGradeLines, combineGrades } from '../stocks/newsGrade.js';

const GRADES_FILE = 'grades/press.json';
const KEY_FILE = 'grades/press-key.json';

const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

const settings = config.news;
const tz = config.session.timeZone;
const dir = stocksDataDir();
const assets = readJson(dir, 'assets.json').assets;
const kindOf = new Map(assets.map((asset) => [asset.symbol, securityKind(asset.name)]));
const keep = (symbol) => config.study.kinds.includes(kindOf.get(symbol) ?? 'common');
const stored = fs.existsSync(path.join(dir, GRADES_FILE)) ? readJson(dir, GRADES_FILE) : { grades: {} };

/** The scored releases of the given mornings, and what was left out and why. */
function collect(dates) {
  const events = [];
  const mornings = [];
  const skipped = [];
  const left = { severalStocks: 0, notStored: 0, thin: 0, price: 0, repeat: 0 };
  for (const date of dates) {
    const morning = readMorning(dir, date);
    if (!morning.complete) {
      skipped.push(`${date} incomplete`);
      continue;
    }
    mornings.push(date);
    const fromMs = zonedTimeToUtc(date, settings.from, tz);
    const toMs = zonedTimeToUtc(date, settings.to, tz);
    const found = releaseEvents(morning, readNewsRange(dir, fromMs, toMs, SOURCES.press), { fromMs, toMs, keep, settings });
    for (const [reason, n] of Object.entries(found.left)) left[reason] += n;
    for (const event of found.events) events.push({ date, ...event });
  }
  return { events, mornings, skipped, left };
}

const batchName = (i, suffix) => `batch-${String(i + 1).padStart(2, '0')}${suffix}`;

if (arg('export')) {
  const folder = arg('export');
  const { events } = collect(listMornings(dir));
  // Shuffled by a hash of the id: a grader cannot read the day or the hour from the order.
  const items = events.flatMap((event) => event.items)
    .filter((item) => !stored.grades[item.id])
    .map((item) => ({ item, order: createHash('sha1').update(item.id).digest('hex') }))
    .sort((a, b) => (a.order < b.order ? -1 : 1))
    .map(({ item }, i) => ({ n: i + 1, id: item.id, symbol: item.symbols[0], headline: item.headline.replace(/\s+/g, ' ').trim() }));
  fs.mkdirSync(folder, { recursive: true });
  const batches = Math.ceil(items.length / settings.gradeBatch);
  for (let i = 0; i < batches; i++) {
    const lines = items.slice(i * settings.gradeBatch, (i + 1) * settings.gradeBatch)
      .map(({ n, symbol, headline }) => `${n}\t${symbol}\t${headline}`);
    fs.writeFileSync(path.join(folder, batchName(i, '.txt')), `${lines.join('\n')}\n`);
  }
  writeJson(dir, KEY_FILE, { exportedAt: new Date().toISOString(), batchSize: settings.gradeBatch, items: items.map(({ n, id }) => ({ n, id })) });
  console.log(`${items.length} headlines without a grade, in ${batches} files: ${folder}`);
} else if (arg('import')) {
  const folder = arg('import');
  const model = arg('model');
  if (!model) throw new Error('--model <the model that graded>');
  const key = readJson(dir, KEY_FILE);
  const idOf = new Map(key.items.map(({ n, id }) => [n, id]));
  const grades = { ...stored.grades };
  let read = 0;
  const bad = [];
  const unknown = [];
  for (const name of fs.readdirSync(folder).filter((file) => /^batch-\d+\.grades\.txt$/.test(file)).sort()) {
    const parsed = parseGradeLines(fs.readFileSync(path.join(folder, name), 'utf8'));
    bad.push(...parsed.bad.map((line) => `${name}: ${line}`));
    for (const [n, grade] of parsed.grades) {
      if (!idOf.has(n)) {
        unknown.push(`${name}: ${n}`);
        continue;
      }
      grades[idOf.get(n)] = { ...grade, model };
      read++;
    }
  }
  const missing = key.items.filter(({ id }) => !grades[id]).map(({ n }) => n);
  writeJson(dir, GRADES_FILE, { gradedAt: new Date().toISOString(), grades });
  console.log(`${read} grades read, ${Object.keys(grades).length} stored in ${GRADES_FILE}.`);
  console.log(`Without a grade: ${missing.length}${missing.length ? ` (${missing.slice(0, 40).join(' ')}${missing.length > 40 ? ' …' : ''})` : ''}`);
  if (bad.length) console.log(`Lines that are not a grade (${bad.length}):\n  ${bad.slice(0, 20).join('\n  ')}`);
  if (unknown.length) console.log(`Numbers that were never handed out (${unknown.length}): ${unknown.slice(0, 20).join(', ')}`);
} else {
  const set = arg('set');
  if (!['explore', 'check'].includes(set)) throw new Error('--export <folder>, --import <folder> --model <name>, or --set explore|check');
  const dates = listMornings(dir).filter((date) => (set === 'explore' ? date < settings.checkFrom : date >= settings.checkFrom));
  const { events: scored, mornings, skipped, left } = collect(dates);
  const events = scored.map((event) => {
    const grade = combineGrades(event.items.map((item) => stored.grades[item.id]).filter(Boolean));
    return { ...event, grade: grade?.grade ?? null, category: grade?.category ?? null };
  });
  const graded = events.filter((event) => event.grade !== null);

  const header = reportHeader(settings);
  const rows = [];
  const out = [];
  const say = (text = '') => out.push(text);
  function line(label, list) {
    const { text, row } = reportLine(label, list, settings);
    rows.push(row);
    return text;
  }
  function split(title, list, keyOf, names) {
    say();
    say(title);
    for (const name of names) say(line(`  ${name}`, list.filter((event) => keyOf(event) === name)));
  }
  const gradeName = (grade) => `${grade > 0 ? '+' : ''}${grade}`;
  const movedOf = (event) => (event.movedPct === null ? null : bucketOf(event.movedPct, settings.movedEdges, settings.movedNames));

  say(`Press releases on ${mornings.length} mornings (${mornings[0]} .. ${mornings.at(-1)}), the ${set} set. One stock named, ordinary shares,`
    + ` released ${settings.from}-${settings.to} New York, price paid $${settings.minPrice}-${settings.maxPrice}.`);
  say(`Bought at the open of the first minute bar starting ${settings.reactMinutes} min after the release. Scored on the bars before the`
    + ' open only: a late release has less time than the columns say, the last price before the open stands in.');
  say(`R = one generic trade: stop ${settings.stopPct}%, target ${settings.targetPct}%, sold after ${settings.bracketMinutes} min or at the open; before costs`
    + ` (0.25% per side = ${(0.5 / settings.stopPct).toFixed(3)} R, 0.5% per side = ${(1 / settings.stopPct).toFixed(2)} R).`);
  say(`${events.length} releases bought. Left out: ${left.severalStocks} name several stocks, ${left.notStored} not an ordinary share in the stored morning,`
    + ` ${left.thin} no bar to buy at, ${left.price} outside the price band, ${left.repeat} the stock's earlier release still running.`
    + `${skipped.length ? ` Skipped: ${skipped.join('; ')}.` : ''}`);
  say(`Graded from the headline alone, blind to prices: ${graded.length} of ${events.length}.`);

  say();
  say(header);
  say(line('all', events));
  split('grade', graded, (event) => gradeName(event.grade), GRADES.map(gradeName));

  const { minGrade } = settings.primary;
  say();
  say(`the grade under test: ${gradeName(minGrade)} against the rest`);
  say(line(`  graded ${gradeName(minGrade)}`, graded.filter((event) => event.grade >= minGrade)));
  say(line('  graded lower', graded.filter((event) => event.grade < minGrade)));

  split('kind of news', graded, (event) => event.category, CATEGORIES);
  split("StockTitan's impact score (first release)", events, (event) => String(event.items[0].impact), ['1', '2', '3', '4', '5']);
  split("StockTitan's sentiment score (first release)", events, (event) => String(event.items[0].sentiment), ['1', '2', '3', '4', '5']);
  split('price paid, against the last close', events, movedOf, settings.movedNames);
  split('time bought (New York)', events, (event) => bucketOf(event.minutesToOpen, settings.toOpenEdges, settings.toOpenNames), settings.toOpenNames);
  split(`graded ${gradeName(minGrade)}: price paid, against the last close`, graded.filter((event) => event.grade >= minGrade), movedOf, settings.movedNames);

  console.log(out.join('\n'));
  if (arg('out')) {
    fs.writeFileSync(arg('out'), JSON.stringify({ set, settings, mornings, skipped, left, rows, events }));
    console.log(`\nWritten: ${arg('out')}`);
  }
}
