#!/usr/bin/env node
/**
 * Downloads SEC filings from EDGAR into <stocks data>/filings, one file per UTC day. Kept per
 * filing: accession number, the time EDGAR made it public, form, 8-K item numbers, our
 * symbols — no document text.
 *
 * EDGAR's records are per company, not per day: a run asks one record for every company in
 * our asset list (about a quarter of an hour at the configured pace) and then writes every day
 * of the range. A day counts as complete when the run started after it ended.
 *
 * A refusal (HTTP 403) stops the run and is not retried or worked around.
 *
 *   node src/scripts/downloadStockFilings.mjs                 # the days the stored mornings need, up to today
 *   node src/scripts/downloadStockFilings.mjs --from 2026-09-25 --to 2026-12-28
 *   --force   download again although every day of the range is stored complete
 *
 * Needs SEC_CONTACT_EMAIL in .env: the SEC asks automated readers to name a contact.
 */
import 'dotenv/config';
import config from '../../config/stocks.js';
import { stocksDataDir, listMornings, readJson } from '../stocks/morningStore.js';
import { SOURCES, writeNewsDay, hasCompleteNewsDay, utcDay } from '../stocks/newsStore.js';
import { securityKind } from '../stocks/scanDelayStudy.js';
import { symbolsByCik, filingsInBlock, olderPages } from '../stocks/secFilings.js';
import { addDays } from '../stocks/sessionTimes.js';

const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const force = args.includes('--force');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const { tickersUrl, submissionsUrl, clientName, requestsPerSecond, parallel, maxRetries, retryMs, kinds } = config.sec;
const contact = process.env.SEC_CONTACT_EMAIL;
if (!contact) throw new Error('SEC_CONTACT_EMAIL is not set in .env: the SEC asks automated readers to name a contact');
const headers = { 'User-Agent': `${clientName} ${contact}`, Accept: 'application/json' };

const source = SOURCES.filings;
const dir = stocksDataDir();
const startedAt = Date.now();
const mornings = listMornings(dir);
// A morning's filings start at the close before it; four days back covers a holiday weekend.
const from = arg('from') ?? (mornings.length ? addDays(mornings[0], -4) : undefined);
const to = arg('to') ?? utcDay(startedAt);
if (!from) {
  console.log('No stored morning and no --from: nothing to download.');
  process.exit(0);
}
const days = [];
for (let day = from; day <= to; day = addDays(day, 1)) days.push(day);
if (!force && days.every((day) => hasCompleteNewsDay(dir, day, source))) {
  console.log(`Every day ${from} .. ${to} is stored complete: nothing to download.`);
  process.exit(0);
}
const fromMs = Date.parse(`${from}T00:00:00Z`);
// Nothing after the start of the run: a company asked late would otherwise hold more than one asked early.
const toMs = Math.min(startedAt, Date.parse(`${addDays(to, 1)}T00:00:00Z`));

// One request leaves every 1/requestsPerSecond seconds, whichever worker sends it.
const gapMs = 1000 / requestsPerSecond;
let nextAt = 0;
let requests = 0;
async function getJson(url) {
  for (let attempt = 0; ; attempt++) {
    const at = Math.max(Date.now(), nextAt);
    nextAt = at + gapMs;
    await sleep(at - Date.now());
    requests++;
    let res;
    try {
      res = await fetch(url, { headers });
    } catch (err) {
      if (attempt >= maxRetries) throw new Error(`${url}: ${err.message} — stopped after ${attempt + 1} tries`);
      await sleep(retryMs * (attempt + 1));
      continue;
    }
    if (res.status === 404) return null;
    if (res.status === 403) throw new Error(`${url}: HTTP 403 — the SEC refused the request, stopped`);
    if (res.status === 429 || res.status >= 500) {
      if (attempt >= maxRetries) throw new Error(`${url}: HTTP ${res.status} — stopped after ${attempt + 1} tries`);
      await sleep(retryMs * (attempt + 1));
      continue;
    }
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status} — stopped`);
    return res.json();
  }
}

const assets = readJson(dir, 'assets.json').assets;
const followed = assets.filter((asset) => kinds.includes(securityKind(asset.name))).map((asset) => asset.symbol);
const tickerRows = Object.values(await getJson(tickersUrl) ?? {});
const byCik = symbolsByCik(tickerRows, followed);
const withRecord = new Set([...byCik.values()].flat()).size;
console.log(`${followed.length} symbols followed (${kinds.join(', ')}); ${withRecord} have an SEC record, in ${byCik.size} companies. `
  + `Range ${from} .. ${to}.`);

const byId = new Map();
let noRecord = 0;
let pagesRead = 0;
let done = 0;
const queue = [...byCik.entries()];
async function worker() {
  for (let next = queue.pop(); next; next = queue.pop()) {
    const [cik, symbols] = next;
    const record = await getJson(submissionsUrl.replace('{file}', `CIK${cik}.json`));
    if (!record) {
      noRecord++;
    } else {
      const blocks = [record.filings?.recent];
      for (const name of olderPages(record, from)) {
        blocks.push(await getJson(submissionsUrl.replace('{file}', name)));
        pagesRead++;
      }
      for (const block of blocks) {
        for (const item of filingsInBlock(block, symbols, fromMs, toMs)) {
          // One filing can name several companies: it is kept once, with the symbols of all.
          const known = byId.get(item.id);
          if (known) known.symbols = [...new Set([...known.symbols, ...item.symbols])];
          else byId.set(item.id, item);
        }
      }
    }
    done++;
    if (done % 500 === 0) console.log(`  ${done} of ${byCik.size} companies, ${byId.size} filings so far`);
  }
}
await Promise.all(Array.from({ length: parallel }, worker));

const byDay = new Map(days.map((day) => [day, []]));
for (const item of byId.values()) byDay.get(utcDay(item.t))?.push(item);
for (const [day, items] of byDay) {
  writeNewsDay(dir, day, items.sort((a, b) => a.t - b.t), startedAt, source);
}
const forms = new Map();
for (const item of byId.values()) forms.set(item.form, (forms.get(item.form) ?? 0) + 1);
const top = [...forms.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([form, n]) => `${form} ${n}`).join(', ');
console.log(`Done: ${byId.size} filings in ${days.length} days, ${requests} requests, ${Math.round((Date.now() - startedAt) / 1000)} s. `
  + `${noRecord} companies without a record, ${pagesRead} older pages read.`);
console.log(`Most frequent forms: ${top}`);
