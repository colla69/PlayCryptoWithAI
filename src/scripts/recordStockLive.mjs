#!/usr/bin/env node
/**
 * The live recorder: once a minute, stores what a live bot could have seen.
 *
 *   movers   the screener page — which stocks are moving (the names)
 *   press    press releases, each stored once with the moment it was first seen
 *   cnbc, tn, yahoo   a live price for the short list of names (three sources, to be graded)
 *   cycles   one line a minute: what was asked, what answered, the short list
 *
 * None of these sources keeps a history, so a rule can only ever be replayed on mornings this
 * recorder ran. It reads public pages with no key and no login, and places no order.
 *
 * It is made to be started blindly, several times a morning, by a scheduler: outside the
 * recording window (config.record, New-York clock, weekdays) or when a recorder already runs
 * for the day, it ends at once.
 *
 *   node src/scripts/recordStockLive.mjs                 # the scheduled run
 *   node src/scripts/recordStockLive.mjs --force [--minutes 3]   # a trial run, any time
 */
import config from '../../config/stocks.js';
import { stocksDataDir } from '../stocks/morningStore.js';
import { zonedClock } from '../stocks/sessionTimes.js';
import {
  recordingWindow, parseScreener, parsePressFeed, parseCnbc, parseYahoo, parseTradernet, quoteShortlist,
} from '../stocks/liveSources.js';
import { appendLive, readLive, compressFinishedDays, takeLock, releaseLock, liveDayDir } from '../stocks/liveStore.js';

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const arg = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

const cfg = config.record;
const dir = stocksDataDir();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
const clock = () => new Date().toISOString().slice(11, 19);

const window = recordingWindow(Date.now(), config);
const { day } = window;
let endMs = window.toMs;
if (flag('force')) {
  endMs = Date.now() + Number(arg('minutes') ?? 3) * 60_000;
} else {
  const now = Date.now();
  const nyClock = zonedClock(now, config.session.timeZone);
  if (!window.isWeekday) {
    console.log(`${day} is not a weekday in New York: nothing to record.`);
    process.exit(0);
  }
  if (now >= window.toMs || window.fromMs - now > cfg.waitBeforeMs) {
    console.log(`${nyClock} New York is outside ${cfg.from}-${cfg.to}: nothing to record.`);
    process.exit(0);
  }
}

if (!takeLock(dir, day)) {
  console.log(`A recorder is already running for ${day}.`);
  process.exit(0);
}
const stop = (code) => {
  releaseLock(dir, day);
  process.exit(code);
};
process.on('SIGINT', () => stop(130));
process.on('SIGTERM', () => stop(143));

const compressed = compressFinishedDays(dir, day);
if (compressed) console.log(`Compressed ${compressed} files of earlier days.`);

// --- reading a source --------------------------------------------------------------------

const pausedUntil = new Map();

/**
 * One request. A refusal (403) ends the use of that source for this run; "too many requests"
 * (429) rests it for cfg.backoffMs. Returns null while a source is resting.
 */
async function get(source, url) {
  if ((pausedUntil.get(source) ?? 0) > Date.now()) return null;
  const at = Date.now();
  try {
    const res = await fetch(url, {
      headers: { 'user-agent': cfg.clientName, accept: '*/*' },
      signal: AbortSignal.timeout(cfg.timeoutMs),
    });
    const text = await res.text();
    if (res.status === 403) {
      pausedUntil.set(source, Infinity);
      console.log(`${clock()} ${source} refused the request (403): not asked again in this run.`);
    } else if (res.status === 429) {
      pausedUntil.set(source, Date.now() + cfg.backoffMs);
      console.log(`${clock()} ${source} answered 429: resting ${cfg.backoffMs / 60_000} min.`);
    }
    return { at, ended: Date.now(), status: res.status, text };
  } catch (err) {
    return { at, ended: Date.now(), status: 0, text: '', error: err.message };
  }
}

/** The answer's stamps and status, plus what `read` makes of its text when it is a 200. */
function stored(answer, read) {
  const { text, ...record } = answer;
  if (answer.status !== 200) return record;
  try {
    return { ...record, ...read(text) };
  } catch (err) {
    return { ...record, error: `unreadable answer: ${err.message}` };
  }
}

// --- the sources --------------------------------------------------------------------------

async function readMovers(session) {
  const answer = await get('movers', cfg.screenerUrl.replace('{session}', session));
  if (!answer) return { note: 'resting', rows: [] };
  const record = stored(answer, (text) => {
    const page = parseScreener(text);
    if (!page) throw new Error('no rows on the page');
    return { total: page.total, rows: page.rows };
  });
  appendLive(dir, day, 'movers', { ...record, session });
  return { status: record.status, error: record.error, rows: record.rows ?? [] };
}

// Releases already stored today are not stored again after a restart.
const press = readLive(dir, day, 'press');
const pressSeen = new Set(press.map((item) => item.id));
let pressPolls = 0;

async function readPress() {
  const answer = await get('press', cfg.pressFeedUrl);
  if (!answer) return { note: 'resting' };
  const record = stored(answer, (text) => ({ items: parsePressFeed(text) }));
  if (!record.items) return { status: record.status, error: record.error };
  // Every item of a process's first poll is new to it, however old: its seenAt is not the
  // moment the release came out.
  const firstPoll = pressPolls === 0;
  pressPolls += 1;
  let fresh = 0;
  for (const item of record.items) {
    if (pressSeen.has(item.id)) continue;
    pressSeen.add(item.id);
    const entry = { seenAt: record.ended, firstPoll, ...item };
    press.push(entry);
    appendLive(dir, day, 'press', entry);
    fresh += 1;
  }
  return { status: record.status, items: record.items.length, fresh };
}

async function readCnbc(symbols) {
  let rows = 0;
  let status;
  for (let i = 0; i < symbols.length; i += cfg.cnbc.symbolsPerRequest) {
    const asked = symbols.slice(i, i + cfg.cnbc.symbolsPerRequest);
    const answer = await get('cnbc', cfg.cnbc.url.replace('{symbols}', asked.join('|')));
    if (!answer) return { note: 'resting' };
    const record = stored(answer, (text) => ({ rows: parseCnbc(JSON.parse(text)) }));
    appendLive(dir, day, 'cnbc', { ...record, asked });
    rows += record.rows?.length ?? 0;
    status = record.status;
  }
  return { status, rows };
}

async function readTradernet(symbols) {
  const tickers = symbols.map((symbol) => `${symbol}.US`).join('+');
  const answer = await get('tn', cfg.tradernet.url.replace('{tickers}', tickers));
  if (!answer) return { note: 'resting' };
  const record = stored(answer, (text) => ({ rows: parseTradernet(JSON.parse(text)) }));
  appendLive(dir, day, 'tn', { ...record, asked: symbols.length });
  return { status: record.status, rows: record.rows?.length ?? 0 };
}

async function readYahoo(symbols) {
  let rows = 0;
  let status;
  for (const symbol of symbols.slice(0, cfg.yahoo.symbols)) {
    const answer = await get('yahoo', cfg.yahoo.url.replace('{symbol}', symbol));
    if (!answer) return { note: 'resting', rows };
    const record = stored(answer, (text) => {
      const quote = parseYahoo(JSON.parse(text), cfg.yahoo.keepBars);
      if (!quote) throw new Error('no chart in the answer');
      return quote;
    });
    appendLive(dir, day, 'yahoo', { ...record, symbol });
    if (record.bars) rows += 1;
    status = record.status;
    await sleep(cfg.yahoo.pauseMs);
  }
  return { status, rows };
}

// --- the loop -----------------------------------------------------------------------------

const brief = (name, result, count) => {
  if (result.note) return `${name} ${result.note}`;
  if (result.status !== 200 || result.error) return `${name} FAILED ${result.status}${result.error ? ` ${result.error}` : ''}`;
  return `${name} ${count}`;
};

async function cycle() {
  const at = Date.now();
  const session = at < window.openMs ? 'pre' : 'reg';
  const [movers, pressPoll] = await Promise.all([readMovers(session), readPress()]);
  const symbols = quoteShortlist(movers.rows, session, press, Date.now(), cfg.quotes);
  const [cnbc, tn, yahoo] = symbols.length
    ? await Promise.all([readCnbc(symbols), readTradernet(symbols), readYahoo(symbols)])
    : [{ note: 'no names' }, { note: 'no names' }, { note: 'no names' }];
  const { rows, ...moversBrief } = movers;
  appendLive(dir, day, 'cycles', {
    at, ended: Date.now(), session, symbols,
    movers: { ...moversBrief, rows: rows.length }, press: pressPoll, cnbc, tn, yahoo,
  });
  console.log([
    `${clock()} ${session}`,
    brief('movers', movers, rows.length),
    brief('press', pressPoll, `+${pressPoll.fresh}`),
    `asked ${symbols.length}`,
    brief('cnbc', cnbc, cnbc.rows),
    brief('tn', tn, tn.rows),
    brief('yahoo', yahoo, yahoo.rows),
  ].join(' | '));
}

if (Date.now() < window.fromMs && !flag('force')) {
  console.log(`Waiting for ${cfg.from} New York.`);
  await sleep(window.fromMs - Date.now());
}
console.log(`Recording ${day} into ${liveDayDir(dir, day)} until ${new Date(endMs).toISOString().slice(11, 16)} UTC.`);

let cycles = 0;
let next = Date.now();
while (Date.now() < endMs) {
  await cycle();
  cycles += 1;
  next += cfg.cycleMs;
  // After a pause longer than a cycle (the computer slept) the next one starts now.
  if (next < Date.now()) next = Date.now();
  await sleep(Math.min(next, endMs) - Date.now());
}
console.log(`Done: ${cycles} cycles for ${day}.`);
stop(0);
