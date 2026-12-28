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
    maxRetries: 5,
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
