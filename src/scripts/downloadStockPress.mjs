#!/usr/bin/env node
/**
 * Downloads press releases from StockTitan's daily archive into <stocks data>/press, one file
 * per New-York day. One page request a day, with a pause between two. Kept per release: time,
 * symbols, headline, link, tags — no body text.
 *
 * Any answer that is not the archive page of the asked day stops the run: a refusal is an
 * answer and is not retried or worked around. The site gives the last three months free and
 * answers 403 for older days (a paid plan): the run goes from the newest day back and ends at
 * the first such day, so what is free gets stored and nothing behind the lock is asked for twice.
 *
 *   node src/scripts/downloadStockPress.mjs                 # the days the stored mornings need, up to today
 *   node src/scripts/downloadStockPress.mjs --from 2026-09-25 --to 2026-12-28
 *   --force   download again days that are already stored complete
 */
import config from '../../config/stocks.js';
import { stocksDataDir, listMornings } from '../stocks/morningStore.js';
import { SOURCES, writeNewsDay, hasCompleteNewsDay } from '../stocks/newsStore.js';
import { parsePressPage, pressPageDay } from '../stocks/pressArchive.js';
import { addDays, zonedDate } from '../stocks/sessionTimes.js';

const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const force = args.includes('--force');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const { archiveUrl, origin, clientName, pauseMs } = config.press;
const source = SOURCES.press;
const dir = stocksDataDir();
const mornings = listMornings(dir);
// A morning's releases start at the close before it; four days back covers a holiday weekend.
const from = arg('from') ?? (mornings.length ? addDays(mornings[0], -4) : undefined);
const to = arg('to') ?? zonedDate(Date.now(), source.timeZone);
if (!from) {
  console.log('No stored morning and no --from: nothing to download.');
  process.exit(0);
}

let done = 0;
let kept = 0;
let total = 0;
let lockedFrom = null;
for (let day = to; day >= from; day = addDays(day, -1)) {
  total++;
  if (!force && hasCompleteNewsDay(dir, day, source)) {
    kept++;
    continue;
  }
  if (done) await sleep(pauseMs);
  const res = await fetch(archiveUrl.replace('{day}', day), {
    headers: { 'User-Agent': clientName, Accept: 'text/html' },
  });
  const html = await res.text();
  if (pressPageDay(html) !== day) {
    throw new Error(`${day}: HTTP ${res.status}, and the answer is not the archive page of that day `
      + `(a block, or the page changed) — stopped, ${done} days downloaded`);
  }
  if (res.status === 403) {
    // The day's own page, without its list: the archive from here back is for subscribers.
    lockedFrom = day;
    break;
  }
  if (!res.ok) throw new Error(`${day}: HTTP ${res.status} — stopped, ${done} days downloaded`);
  const { rows, items } = parsePressPage(html, origin);
  if (items.length !== rows) {
    throw new Error(`${day}: ${rows} rows on the page, ${items.length} readable — the markup changed, stopped`);
  }
  writeNewsDay(dir, day, items, Date.now(), source);
  done++;
  console.log(`${day}: ${items.length} releases, ${new Set(items.flatMap((item) => item.symbols)).size} symbols`);
}
if (lockedFrom) console.log(`${lockedFrom} and earlier: not free to read — nothing stored for those days.`);
console.log(`Done: ${done} downloaded, ${kept} already stored, days asked ${lockedFrom ?? from} .. ${to}.`);
