/**
 * The free live sources the recorder reads, turned into plain rows. Pure: every function takes
 * the text or object a source answered with and returns what is stored.
 *
 *   movers  ChartExchange screener page   the names (whole market, top 100 by % change)
 *   press   StockTitan RSS                press releases as they come out
 *   cnbc    CNBC quote service            live price, many symbols a request
 *   yahoo   Yahoo chart service           live price and the last minute bars, one symbol a request
 *   tn      Tradernet quote export        last trade and bid/ask, many symbols a request
 *
 * Every stamp a source prints is kept beside the price, so a later check can tell how old a
 * price was at the moment it was read.
 */
import { zonedDate, zonedTimeToUtc } from './sessionTimes.js';

const number = (value) => {
  if (value === undefined || value === null || value === '') return null;
  const parsed = Number(String(value).replace(/[,%+]/g, ''));
  return Number.isFinite(parsed) ? parsed : null;
};

/**
 * The window the recorder runs in on the New-York day of `nowMs`.
 * @returns {{ day: string, fromMs: number, toMs: number, openMs: number, isWeekday: boolean }}
 */
export function recordingWindow(nowMs, config) {
  const { timeZone, open } = config.session;
  const day = zonedDate(nowMs, timeZone);
  const [year, month, date] = day.split('-').map(Number);
  const weekday = new Date(Date.UTC(year, month - 1, date)).getUTCDay();
  return {
    day,
    fromMs: zonedTimeToUtc(day, config.record.from, timeZone),
    toMs: zonedTimeToUtc(day, config.record.to, timeZone),
    openMs: zonedTimeToUtc(day, open, timeZone),
    isWeekday: weekday >= 1 && weekday <= 5,
  };
}

/**
 * The screener page carries its rows as an escaped JSON string: \"rows\":[{...},{...}].
 * @returns {{ rows: object[], total: number|null }|null} null when the page holds no rows —
 *   the markup changed or the page is not the screener
 */
export function parseScreener(html) {
  const marker = '\\"rows\\":[';
  const from = html.indexOf(marker);
  if (from < 0) return null;
  const start = from + marker.length - 1;
  const end = html.indexOf('}]', start);
  if (end < 0) return null;
  let rows;
  try {
    rows = JSON.parse(JSON.parse(`"${html.slice(start, end + 2)}"`));
  } catch {
    return null;
  }
  const total = number(/\\"total\\":(\d+)/.exec(html)?.[1]);
  return { rows, total };
}

/**
 * StockTitan's RSS: the symbol is the folder of the release's link (/news/SYMBOL/…).
 * @returns {{ id: string, t: number, symbols: string[], headline: string, url: string }[]}
 */
export function parsePressFeed(xml) {
  const pick = (item, tag) => new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`).exec(item)?.[1]
    ?.replace(/^<!\[CDATA\[|\]\]>$/g, '').trim();
  return (xml.match(/<item[\s\S]*?<\/item>/g) ?? []).flatMap((item) => {
    const url = pick(item, 'link');
    const t = Date.parse(pick(item, 'pubDate') ?? '');
    if (!url || !Number.isFinite(t)) return [];
    const symbol = /\/news\/([^/]+)\//.exec(url)?.[1];
    return [{ id: pick(item, 'guid') ?? url, t, symbols: symbol ? [symbol] : [], headline: pick(item, 'title') ?? '', url }];
  });
}

/** CNBC prints '2026-12-28T12:07:38.501-0500': the offset lacks the colon Date.parse wants. */
const cnbcTime = (text) => {
  const t = Date.parse(String(text ?? '').replace(/([+-]\d\d)(\d\d)$/, '$1:$2'));
  return Number.isFinite(t) ? t : null;
};

/**
 * One row per quote. `last`/`t` are the regular session's last trade; `ext` is the trade
 * outside it (pre-market or after hours) when the service sends one.
 */
export function parseCnbc(body) {
  const quotes = body?.FormattedQuoteResult?.FormattedQuote;
  const list = Array.isArray(quotes) ? quotes : quotes ? [quotes] : [];
  return list.filter((quote) => quote?.symbol && quote.last !== undefined).map((quote) => {
    const ext = quote.ExtendedMktQuote;
    return {
      symbol: quote.symbol,
      last: number(quote.last),
      t: cnbcTime(quote.last_time),
      volume: number(quote.volume),
      prevClose: number(quote.previous_day_closing),
      realTime: quote.realTime === 'true',
      status: quote.curmktstatus ?? null,
      ext: ext ? { type: ext.type ?? null, last: number(ext.last), t: cnbcTime(ext.last_time), volume: number(ext.volume) } : null,
    };
  });
}

/**
 * Yahoo's chart answer for one symbol: the price fields of its header and the last `keepBars`
 * minute bars that hold a trade, as [openTimeSec, o, h, l, c, v]. Outside the regular session
 * the header still shows the regular session's last trade — the bars are the live part.
 */
export function parseYahoo(body, keepBars = 5) {
  const result = body?.chart?.result?.[0];
  if (!result?.meta) return null;
  const { meta } = result;
  const quote = result.indicators?.quote?.[0] ?? {};
  const bars = (result.timestamp ?? [])
    .map((t, i) => [t, quote.open?.[i], quote.high?.[i], quote.low?.[i], quote.close?.[i], quote.volume?.[i]])
    .filter((bar) => bar[4] !== null && bar[4] !== undefined)
    .slice(-keepBars);
  return {
    symbol: meta.symbol,
    price: meta.regularMarketPrice ?? null,
    t: meta.regularMarketTime ? meta.regularMarketTime * 1000 : null,
    volume: meta.regularMarketVolume ?? null,
    prevClose: meta.chartPreviousClose ?? meta.previousClose ?? null,
    bars,
  };
}

/** Tradernet's export: last trade (ltp at ltt), best bid/ask (bbp/bap at bbt/bat), volume, previous close. */
export function parseTradernet(list) {
  return (Array.isArray(list) ? list : []).filter((quote) => quote?.c).map((quote) => ({
    symbol: String(quote.c).replace(/\.US$/, ''),
    ltp: quote.ltp ?? null, ltt: quote.ltt ?? null,
    bbp: quote.bbp ?? null, bbt: quote.bbt ?? null,
    bap: quote.bap ?? null, bat: quote.bat ?? null,
    vol: quote.vol ?? null, pp: quote.pp ?? null,
  }));
}

/** A symbol all three price sources can take: letters only (no class dot, no warrant suffix). */
const PLAIN_SYMBOL = /^[A-Z]{1,5}$/;

/**
 * The names that get a price check this minute: the first movers of the screener at or above
 * the price floor, then the newest names with a recent press release.
 * @param {object[]} moverRows screener rows, in page order
 * @param {'pre'|'reg'} session which price column of the screener applies
 * @param {{ t: number, symbols: string[] }[]} press releases seen so far
 */
export function quoteShortlist(moverRows, session, press, nowMs, quotes) {
  const picked = [];
  const add = (symbol) => {
    if (PLAIN_SYMBOL.test(symbol ?? '') && !picked.includes(symbol)) picked.push(symbol);
  };
  for (const row of moverRows) {
    if (picked.length >= quotes.movers) break;
    if (number(row[`${session}_price`]) >= quotes.minPrice) add(row.display);
  }
  const moverCount = picked.length;
  const recent = press
    .filter((item) => item.t <= nowMs && item.t > nowMs - quotes.pressMinutes * 60_000)
    .sort((a, b) => b.t - a.t);
  for (const item of recent) {
    for (const symbol of item.symbols) {
      if (picked.length - moverCount < quotes.pressNames) add(symbol);
    }
  }
  return picked;
}
