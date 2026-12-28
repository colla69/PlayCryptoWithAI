#!/usr/bin/env node
/**
 * Downloads what the float and relative-volume measurement needs, into <stocks data>/float:
 *
 *   shares.json  share counts from each company's SEC filings: [period day, filing day, count]
 *   splits.json  splits since long before the first stored morning (Alpaca)
 *   daily.json   shares traded and average price per day, from some weeks before the first
 *                stored morning (Alpaca)
 *
 * for every ordinary share that passed the push measurement's listing filter
 * (config.push.filter) at some minute of a stored morning — the stocks that measurement reads.
 *
 * Easy on the SEC by design:
 *   - the pace is config.sec.requestsPerSecond, far under the SEC's limit;
 *   - a company already in shares.json is not asked again (--refresh asks again), and the
 *     file is saved on the way, so a stopped run loses nothing;
 *   - the second concept is asked only when the first has no current count
 *     (config.float.currentWithinDays);
 *   - depositary shares are not asked for: their filings count ordinary shares.
 * A refusal (HTTP 403) stops the run and is not retried or worked around.
 *
 * The share counts are shares outstanding, not the float (see floatData.js).
 *
 *   node src/scripts/downloadStockFloat.mjs
 *   --only shares|daily   one half only (daily = splits.json and daily.json)
 *   --refresh             ask the SEC again for companies already stored
 *
 * Needs SEC_CONTACT_EMAIL (shares) and the Alpaca keys (daily) in .env.
 */
import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import config from '../../config/stocks.js';
import { createAlpacaData } from '../stocks/alpacaData.js';
import { stocksDataDir, listMornings, readMorning, readJson, writeJson } from '../stocks/morningStore.js';
import { securityKind } from '../stocks/scanDelayStudy.js';
import { symbolStates, passes } from '../stocks/gapScan.js';
import { symbolsByCik } from '../stocks/secFilings.js';
import { createSecClient } from '../stocks/secClient.js';
import { shareFacts, isDepositary } from '../stocks/floatData.js';
import { addDays, zonedDate } from '../stocks/sessionTimes.js';

const SHARES_FILE = 'float/shares.json';

const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;
if (only && !['shares', 'daily'].includes(only)) throw new Error(`--only takes shares or daily, not ${only}`);
const refresh = args.includes('--refresh');
const filter = config.study.filters.find((entry) => entry.name === config.push.filter);
if (!filter) throw new Error(`config.push.filter names no study filter: ${config.push.filter}`);

const dir = stocksDataDir();
const startedAt = Date.now();
const mornings = listMornings(dir);
if (!mornings.length) {
  console.log('No stored morning: nothing to download.');
  process.exit(0);
}
const assets = readJson(dir, 'assets.json').assets;
const kindOf = new Map(assets.map((asset) => [asset.symbol, securityKind(asset.name)]));
const nameOf = new Map(assets.map((asset) => [asset.symbol, asset.name]));
const wanted = new Set();
for (const date of mornings) {
  const morning = readMorning(dir, date);
  for (const [symbol, entry] of Object.entries(morning.symbols)) {
    if (wanted.has(symbol) || !config.study.kinds.includes(kindOf.get(symbol) ?? 'common')) continue;
    for (const state of symbolStates(entry, morning.session.preOpen)) {
      if (!passes(state, filter)) continue;
      wanted.add(symbol);
      break;
    }
  }
}
const symbols = [...wanted].sort();
const first = mornings[0];
const last = mornings.at(-1);
console.log(`${symbols.length} stocks passed "${filter.name}" on ${mornings.length} stored mornings (${first} .. ${last}).`);

if (only !== 'daily') {
  const { tickersUrl, parallel, requestsPerSecond } = config.sec;
  const { conceptUrl, concepts, currentWithinDays, saveEvery } = config.float;
  const { getJson, stats } = createSecClient();
  const askFor = symbols.filter((symbol) => !isDepositary(nameOf.get(symbol)));
  const stored = !refresh && fs.existsSync(path.join(dir, SHARES_FILE)) ? readJson(dir, SHARES_FILE).symbols : {};
  const missing = askFor.filter((symbol) => !stored[symbol]);
  const byCik = symbolsByCik(Object.values(await getJson(tickersUrl) ?? {}), missing);
  console.log(`Share counts: ${askFor.length - missing.length} of ${askFor.length} stocks are stored already, `
    + `${byCik.size} companies to ask at ${requestsPerSecond} requests a second.`);

  const save = () => writeJson(dir, SHARES_FILE, { downloadedAt: new Date(startedAt).toISOString(), symbols: stored });
  const current = addDays(last, -currentWithinDays);
  const queue = [...byCik.entries()];
  const odd = [];
  let done = 0;
  async function worker() {
    for (let next = queue.pop(); next; next = queue.pop()) {
      const [cik, ofCompany] = next;
      const counts = [];
      for (const { taxonomy, concept, splitsAfter } of concepts) {
        const url = conceptUrl.replace('{cik}', cik).replace('{taxonomy}', taxonomy).replace('{concept}', concept);
        const body = await getJson(url);
        const list = body?.units?.shares;
        if (list !== undefined && !Array.isArray(list)) odd.push(`CIK ${cik} ${taxonomy}/${concept}: ${JSON.stringify(list).slice(0, 160)}`);
        const facts = shareFacts(body);
        if (facts.length) counts.push({ concept: `${taxonomy}/${concept}`, splitsAfter, facts });
        if (facts.some(([end]) => end >= current)) break;
      }
      for (const symbol of ofCompany) stored[symbol] = { cik, counts };
      done++;
      if (done % saveEvery === 0) {
        save();
        console.log(`  ${done} of ${byCik.size} companies`);
      }
    }
  }
  await Promise.all(Array.from({ length: parallel }, worker));
  save();
  const noRecord = askFor.filter((symbol) => !stored[symbol]);
  const noCount = askFor.filter((symbol) => stored[symbol] && !stored[symbol].counts.length);
  console.log(`Share counts: ${askFor.length - noRecord.length - noCount.length} of ${askFor.length} stocks have one, `
    + `${noRecord.length} have no SEC record under their symbol, ${noCount.length} a record without a count; `
    + `${symbols.length - askFor.length} depositary shares not asked for. ${stats.requests} requests.`);
  if (odd.length) console.log(`Answers that were not a list of facts (${odd.length}):\n  ${odd.join('\n  ')}`);
}

if (only !== 'shares') {
  const { splitLookbackDays, dailyLookbackDays } = config.float;
  const client = createAlpacaData();
  const splitsFrom = addDays(first, -splitLookbackDays);
  const actions = await client.getCorporateActions({ types: ['reverse_split', 'forward_split'], start: splitsFrom, end: last });
  writeJson(dir, 'float/splits.json', { downloadedAt: new Date(startedAt).toISOString(), from: splitsFrom, to: last, actions });

  const dailyFrom = addDays(first, -dailyLookbackDays);
  const { bars } = await client.getBars({ symbols, timeframe: '1Day', start: dailyFrom, end: last, adjustment: 'raw' });
  const days = new Set();
  const rows = {};
  for (const [symbol, list] of Object.entries(bars)) {
    rows[symbol] = list.map((bar) => {
      const day = zonedDate(Date.parse(bar.t), config.session.timeZone);
      days.add(day);
      return [day, bar.v, bar.vw];
    });
  }
  writeJson(dir, 'float/daily.json', {
    downloadedAt: new Date(startedAt).toISOString(), from: dailyFrom, to: last, marketDays: [...days].sort(), symbols: rows,
  });
  const splitCount = Object.values(actions).reduce((sum, list) => sum + list.length, 0);
  console.log(`Daily bars: ${Object.keys(rows).length} of ${symbols.length} stocks, ${days.size} market days ${dailyFrom} .. ${last}. `
    + `Splits: ${splitCount} since ${splitsFrom}.`);
}
console.log(`Done in ${Math.round((Date.now() - startedAt) / 1000)} s.`);
