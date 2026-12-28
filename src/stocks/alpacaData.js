/**
 * Alpaca market data — the only module that calls Alpaca.
 *
 * Read-only by construction: bars, the symbol list, the trading calendar, corporate actions
 * and news headlines. There is no order call here and none may be added to this file; a trader, if one
 * is ever built, is a separate module with its own review.
 *
 * Keys come from the environment (APCA_API_KEY_ID / APCA_API_SECRET_KEY) and travel in
 * request headers only — never in a URL, a log line or an error message.
 */
import config from '../../config/stocks.js';

export class AlpacaError extends Error {
  constructor(status, message) {
    super(`Alpaca HTTP ${status}: ${message}`);
    this.name = 'AlpacaError';
    this.status = status;
  }
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const toIso = (value) => (typeof value === 'number' ? new Date(value).toISOString() : value);

function messageOf(text) {
  try {
    return String(JSON.parse(text).message ?? text).slice(0, 200);
  } catch {
    return text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
  }
}

/**
 * @param {object} [deps]
 * @param {string} [deps.keyId]
 * @param {string} [deps.secret]
 * @param {typeof fetch} [deps.fetchImpl] injected in tests
 * @param {(ms:number)=>Promise<void>} [deps.sleep] injected in tests
 * @param {()=>number} [deps.now]
 * @param {object} [deps.settings] config.alpaca
 */
export function createAlpacaData({
  keyId = process.env.APCA_API_KEY_ID,
  secret = process.env.APCA_API_SECRET_KEY,
  fetchImpl = globalThis.fetch,
  sleep = defaultSleep,
  now = Date.now,
  settings = config.alpaca,
} = {}) {
  if (!keyId || !secret) {
    throw new Error('Alpaca keys missing: set APCA_API_KEY_ID and APCA_API_SECRET_KEY in .env');
  }
  const headers = { 'APCA-API-KEY-ID': keyId, 'APCA-API-SECRET-KEY': secret };
  const stats = { calls: 0, retries: 0 };

  /** How long until the rate-limit window reopens, from the response headers. */
  function resetWaitMs(res) {
    const reset = Number(res.headers.get('x-ratelimit-reset'));
    if (!Number.isFinite(reset) || reset <= 0) return 5000;
    return Math.min(65_000, Math.max(1000, reset * 1000 - now() + 500));
  }

  async function request(base, path, params = {}) {
    const query = new URLSearchParams(
      Object.entries(params).filter(([, value]) => value !== undefined && value !== null),
    ).toString();
    const url = `${base}${path}${query ? `?${query}` : ''}`;

    for (let attempt = 0; ; attempt++) {
      let res;
      stats.calls++;
      try {
        res = await fetchImpl(url, { headers });
      } catch (err) {
        if (attempt >= settings.maxRetries) throw new Error(`Alpaca request failed: ${err.message}`);
        stats.retries++;
        await sleep(1000 * 2 ** attempt);
        continue;
      }
      if (res.status === 200) {
        const body = await res.json();
        // Out of calls for this window: wait here rather than collect a 429 on the next one.
        if (res.headers.get('x-ratelimit-remaining') === '0') await sleep(resetWaitMs(res));
        return body;
      }
      const text = await res.text();
      const retryable = res.status === 429 || res.status >= 500;
      if (!retryable || attempt >= settings.maxRetries) throw new AlpacaError(res.status, messageOf(text));
      stats.retries++;
      await sleep(res.status === 429 ? resetWaitMs(res) : 1000 * 2 ** attempt);
    }
  }

  /**
   * Bars for many symbols. Splits the list into requests the API accepts and follows every
   * page. A symbol the API rejects as invalid is dropped and reported, not fatal — the
   * inactive part of the symbol list contains entries like "H024400".
   *
   * @param {object} q
   * @param {string[]} q.symbols
   * @param {string} q.timeframe '1Min' | '1Day' | ...
   * @param {string|number} q.start ISO string, date, or UTC ms
   * @param {string|number} [q.end] inclusive; omit to let the API serve up to what the plan allows
   * @param {string} [q.feed]
   * @param {'raw'|'split'|'dividend'|'all'} [q.adjustment]
   * @returns {Promise<{bars: Record<string, object[]>, invalid: string[]}>}
   */
  async function getBars({ symbols, timeframe, start, end, feed = settings.historyFeed, adjustment = 'raw' }) {
    const bars = {};
    const invalid = [];
    for (let i = 0; i < symbols.length; i += settings.symbolsPerRequest) {
      let chunk = symbols.slice(i, i + settings.symbolsPerRequest);
      let pageToken;
      while (chunk.length) {
        let body;
        try {
          body = await request(settings.dataUrl, '/v2/stocks/bars', {
            symbols: chunk.join(','), timeframe, start: toIso(start), end: toIso(end),
            feed, adjustment, sort: 'asc', limit: settings.pageLimit, page_token: pageToken,
          });
        } catch (err) {
          const bad = err instanceof AlpacaError && err.status === 400
            ? /invalid symbol: (\S+)/.exec(err.message)?.[1] : null;
          if (!bad || !chunk.includes(bad)) throw err;
          // Symbols are validated before any data is returned, so nothing of this chunk
          // has been collected yet: drop the symbol and start the chunk again.
          invalid.push(bad);
          chunk = chunk.filter((symbol) => symbol !== bad);
          pageToken = undefined;
          continue;
        }
        for (const [symbol, list] of Object.entries(body.bars ?? {})) {
          if (bars[symbol]) bars[symbol].push(...list);
          else bars[symbol] = [...list];
        }
        pageToken = body.next_page_token;
        if (!pageToken) break;
      }
    }
    return { bars, invalid };
  }

  /** @param {'active'|'inactive'} status */
  async function getAssets(status) {
    return request(settings.tradingUrl, '/v2/assets', { status, asset_class: 'us_equity' });
  }

  /** Trading days with open and close in exchange time, half days included. */
  async function getCalendar(start, end) {
    return request(settings.tradingUrl, '/v2/calendar', { start, end });
  }

  /**
   * @param {object} q
   * @param {string[]} q.types e.g. ['reverse_split', 'forward_split']
   * @param {string} q.start 'YYYY-MM-DD' (ex-date)
   * @param {string} q.end
   * @returns {Promise<Record<string, object[]>>} lists keyed as the API names them (reverse_splits, ...)
   */
  async function getCorporateActions({ types, start, end }) {
    const actions = {};
    let pageToken;
    do {
      const body = await request(settings.dataUrl, '/v1/corporate-actions', {
        types: types.join(','), start, end, limit: 1000, page_token: pageToken,
      });
      for (const [kind, list] of Object.entries(body.corporate_actions ?? {})) {
        (actions[kind] ??= []).push(...list);
      }
      pageToken = body.next_page_token;
    } while (pageToken);
    return actions;
  }

  /**
   * Headlines created from `start` to `end`, oldest first, every page. Without `symbols` it
   * returns every headline, tagged or not.
   *
   * @param {object} q
   * @param {string|number} q.start ISO string or UTC ms
   * @param {string|number} q.end
   * @param {string[]} [q.symbols] only headlines tagged with one of these
   * @returns {Promise<object[]>} raw API items: { id, created_at, updated_at, headline, symbols, source, author, url, ... }
   */
  async function getNews({ start, end, symbols }) {
    const news = [];
    let pageToken;
    do {
      const body = await request(settings.dataUrl, '/v1beta1/news', {
        start: toIso(start), end: toIso(end), symbols: symbols?.length ? symbols.join(',') : undefined,
        sort: 'asc', limit: settings.newsPageLimit, include_content: false, page_token: pageToken,
      });
      news.push(...(body.news ?? []));
      pageToken = body.next_page_token;
    } while (pageToken);
    return news;
  }

  return { getBars, getAssets, getCalendar, getCorporateActions, getNews, stats };
}
