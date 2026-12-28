/**
 * Stocks research config. Kept apart from config/default.js on purpose: the stocks side is
 * its own process, account and data folder and shares no setting with the crypto bot.
 *
 * Nothing here trades. The only endpoints used are market data, the symbol list, the trading
 * calendar and corporate actions — all read-only.
 */
export default {
  alpaca: {
    dataUrl: 'https://data.alpaca.markets',
    // Symbol list and trading calendar only. No order endpoint is called from this code.
    tradingUrl: 'https://paper-api.alpaca.markets',
    // 'sip' = trades from every exchange. The free plan serves it once it is 15 minutes old.
    historyFeed: 'sip',
    // 'iex' = the one real-time feed on the free plan, a single exchange (~2.5% of volume).
    liveFeed: 'iex',
    historyDelayMinutes: 15,
    // 3,000 symbols per request worked and 13,000 failed on URL length (probe 2026-12-28).
    symbolsPerRequest: 2000,
    // API maximum. It counts data points over all symbols of a request, not per symbol.
    pageLimit: 10000,
    // API maximum for the news endpoint: 50 headlines a page.
    newsPageLimit: 50,
    maxRetries: 5,
  },

  // Press releases (downloadStockPress.mjs): StockTitan's daily archive, one page per New-York
  // day with every release of that day. Only the last three months are free to read; older
  // days are locked and are not downloaded, so the stored days are the only copy later. The
  // site's terms do not allow automated reading; it is read on the account owner's decision
  // (2026-12-28). The client names itself plainly, and a refusal (a block, a bot check, the
  // lock) ends the download — it is never worked around.
  press: {
    archiveUrl: 'https://www.stocktitan.net/news/{day}/',
    origin: 'https://www.stocktitan.net',
    clientName: 'quote-check/0.1',
    // One page at a time with this pause between two: the ~95 pages the stored mornings need
    // take about five minutes.
    pauseMs: 3000,
  },

  // SEC filings (downloadStockFilings.mjs): EDGAR's own records, free and open to automated
  // reading under its fair-access rule — at most 10 requests a second, with a User-Agent that
  // names a contact. The contact comes from SEC_CONTACT_EMAIL in .env, never from code. A
  // refusal (HTTP 403, the SEC's answer to a reader it has blocked) ends the download.
  sec: {
    tickersUrl: 'https://www.sec.gov/files/company_tickers.json',
    submissionsUrl: 'https://data.sec.gov/submissions/{file}',
    clientName: 'quote-check/0.1',
    // Well under the SEC's limit of 10 a second: one record per company, about 5,000
    // companies, takes about a quarter of an hour.
    requestsPerSecond: 6,
    parallel: 4,
    // A request that failed on the network, with 429 or with 5xx is asked again this many
    // times, waiting retryMs longer each time.
    maxRetries: 4,
    retryMs: 2000,
    // Kinds of security whose company is asked for, by scanDelayStudy.securityKind(): funds
    // file nothing a gap scan can use, and a warrant or unit belongs to a company that is
    // already asked for through its ordinary share.
    kinds: ['common'],
  },

  // US session in exchange time. The calendar endpoint overrides `close` on half days.
  session: {
    timeZone: 'America/New_York',
    preMarketOpen: '04:00',
    open: '09:30',
    close: '16:00',
  },

  download: {
    // A thinly traded stock may not have printed the day before: look back this far for its
    // last close.
    prevCloseLookbackDays: 7,
    // Minute bars after the open and the single-exchange bars are fetched only for stocks that
    // reach this floor before the open. It saves downloads and is not a strategy threshold —
    // keep it below every filter the measurements test.
    candidateFloor: { minGapPct: 5, minVolume: 10000 },
  },

  // Measurements over stored mornings (runStockScanDelay.mjs) and the live look
  // (stockScanNow.mjs). These are measuring sticks, not a strategy: several settings are run
  // side by side so that no single threshold is baked in before it has been tested.
  study: {
    // The delay being priced: the free plan's all-exchange feed.
    delayMinutes: 15,
    // Gap in % over the last close, shares traded since 4:00, price in dollars.
    filters: [
      { name: 'gap>=10% vol>=50k', minGapPct: 10, minVolume: 50000 },
      { name: 'gap>=10% vol>=50k $1-20', minGapPct: 10, minVolume: 50000, minPrice: 1, maxPrice: 20 },
      { name: 'gap>=20% vol>=100k $1-20', minGapPct: 20, minVolume: 100000, minPrice: 1, maxPrice: 20 },
    ],
    // The filter the live look prints (by name).
    liveFilter: 'gap>=10% vol>=50k $1-20',
    // Kinds of security kept, by the name rule in scanDelayStudy.securityKind().
    kinds: ['common'],
    // A single-exchange price older than this is not a live price.
    iexFreshMinutes: 5,
  },
};
