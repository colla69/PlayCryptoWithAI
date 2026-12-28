/**
 * Dated items on disk — headlines, press releases, SEC filings — one file per day under
 * <stocks data>/<folder>, so that anything measured on them can be rerun from disk like the
 * mornings.
 *
 *   { day: 'YYYY-MM-DD' (in the source's zone), downloadedAt, complete, items: Item[] }
 *   Item = { id, t, symbols, headline, ... }   t = UTC ms; the rest depends on the source
 *
 * A source says where its files live and which calendar its days follow. The default is the
 * Alpaca headlines, so the calls written before the other sources existed read as they did.
 */
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { writeAtomic } from './morningStore.js';
import { zonedDate, zonedTimeToUtc, addDays } from './sessionTimes.js';

export const SOURCES = {
  // Alpaca's news endpoint, asked for by UTC day.
  alpaca: { folder: 'news', timeZone: 'UTC', script: 'downloadStockNews.mjs' },
  // StockTitan's archive: one page per New-York day.
  press: { folder: 'press', timeZone: 'America/New_York', script: 'downloadStockPress.mjs' },
  // SEC filings, stamped with the time EDGAR made them public and stored by UTC day.
  filings: { folder: 'filings', timeZone: 'UTC', script: 'downloadStockFilings.mjs' },
};

export const newsPath = (dir, day, source = SOURCES.alpaca) => path.join(dir, source.folder, `${day}.json.gz`);

/** 'YYYY-MM-DD' of an instant in UTC. */
export const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/** API item -> what is kept. Summaries, bodies and images are not stored. */
export function compactNews(item) {
  return {
    id: item.id,
    t: Date.parse(item.created_at),
    u: Date.parse(item.updated_at),
    symbols: item.symbols ?? [],
    headline: item.headline,
    source: item.source,
    url: item.url,
  };
}

/**
 * @param {string} day in the source's zone
 * @param {object[]} items
 * @param {number} downloadedAtMs a day fetched before it ended is stored as incomplete
 */
export function writeNewsDay(dir, day, items, downloadedAtMs, source = SOURCES.alpaca) {
  const complete = downloadedAtMs >= zonedTimeToUtc(addDays(day, 1), '00:00', source.timeZone);
  const file = newsPath(dir, day, source);
  writeAtomic(file, zlib.gzipSync(JSON.stringify({
    day, downloadedAt: new Date(downloadedAtMs).toISOString(), complete, items,
  })));
  return file;
}

export function readNewsDay(dir, day, source = SOURCES.alpaca) {
  return JSON.parse(zlib.gunzipSync(fs.readFileSync(newsPath(dir, day, source))).toString('utf8'));
}

/** True when the day is stored and was downloaded after it ended. */
export function hasCompleteNewsDay(dir, day, source = SOURCES.alpaca) {
  return fs.existsSync(newsPath(dir, day, source)) && readNewsDay(dir, day, source).complete === true;
}

/**
 * Stored items stamped in [fromMs, toMs), oldest first, each id once. A day missing from disk
 * is an error: a silent hole would read as "no news".
 */
export function readNewsRange(dir, fromMs, toMs, source = SOURCES.alpaca) {
  const byId = new Map();
  if (toMs <= fromMs) return [];
  const last = zonedDate(toMs - 1, source.timeZone);
  for (let day = zonedDate(fromMs, source.timeZone); day <= last; day = addDays(day, 1)) {
    if (!fs.existsSync(newsPath(dir, day, source))) {
      throw new Error(`${source.folder} for ${day} is not stored: run src/scripts/${source.script}`);
    }
    for (const item of readNewsDay(dir, day, source).items) {
      if (item.t >= fromMs && item.t < toMs) byId.set(item.id, item);
    }
  }
  return [...byId.values()].sort((a, b) => a.t - b.t);
}
