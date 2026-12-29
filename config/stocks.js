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
    // The SEC allows 10 a second and answers a reader above that with a ten-minute block.
    // 8 keeps a little room: the pace is kept on our side of the network, and requests can
    // arrive closer together than they left. One record per company, about 5,000 companies,
    // takes about 10 minutes.
    requestsPerSecond: 8,
    // Requests in flight at once. An answer takes up to a second, so fewer than the pace
    // would hold the download below it.
    parallel: 8,
    // A request that failed on the network, with 429 or with 5xx is asked again this many
    // times, waiting retryMs longer each time.
    maxRetries: 4,
    retryMs: 2000,
    // Kinds of security whose company is asked for, by scanDelayStudy.securityKind(): funds
    // file nothing a gap scan can use, and a warrant or unit belongs to a company that is
    // already asked for through its ordinary share.
    kinds: ['common'],
  },

  // The live recorder (recordStockLive.mjs): once a minute it stores what a live bot could have
  // seen — the movers page, new press releases and a live price for a short list of names — so
  // that a rule can later be replayed on exactly that view. None of these sources keeps a
  // history: a morning that was not recorded cannot be recovered. No key and no login. The
  // client names itself plainly; a source that refuses (HTTP 403) is left alone for the rest
  // of the run, as with the press archive above.
  record: {
    // New-York clock: from the start of the pre-market until two hours after the open, the
    // hours the fast style trades. Every weekday is recorded, market holidays included — a
    // holiday costs a few megabytes and no stored morning will ever ask for it.
    from: '04:00',
    to: '11:30',
    cycleMs: 60_000,
    // A start this long before `from` waits for it; an earlier start ends at once and leaves
    // the day to the next scheduled start.
    waitBeforeMs: 35 * 60_000,
    clientName: 'quote-check/0.1',
    timeoutMs: 25_000,
    // HTTP 429 (too many requests): the source is left alone this long.
    backoffMs: 10 * 60_000,
    // The names: ChartExchange's screener, whole market, the top 100 by % change. {session}
    // is 'pre' before the open and 'reg' after it. Names ~2 minutes old (measured 2026-12-28);
    // its prices are not reliable, hence the price check below.
    screenerUrl: 'https://chartexchange.com/screener/?equity_type_name=ad,cs'
      + '&display_group=BATS,NASDAQ,NYSE,NYSEAMERICAN&currency=USD&sort={session}_change_pct,desc&per_page=100'
      + '&view_cols=display,reg_date,reg_price,reg_change_pct,reg_volume,pre_date,pre_price,pre_change_pct,pre_volume,shares_float,market_cap',
    // Press releases as they come out: the newest 100, about three hours.
    pressFeedUrl: 'https://www.stocktitan.net/rss',
    // The short list that gets a price check each minute: the first `movers` names of the
    // screener priced at `minPrice` dollars or more, then the `pressNames` newest names with a
    // press release in the last `pressMinutes`.
    quotes: { movers: 40, minPrice: 1, pressNames: 20, pressMinutes: 30 },
    // Three price sources side by side, so they can be graded against the stored bars before
    // one is trusted. CNBC and Tradernet take many symbols in a request; Yahoo takes one, so
    // only the first `symbols` of the short list are asked, `pauseMs` apart, and the last
    // `keepBars` minute bars of each answer are kept.
    cnbc: {
      url: 'https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol?symbols={symbols}'
        + '&requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=1&output=json',
      symbolsPerRequest: 25,
    },
    tradernet: { url: 'https://tradernet.com/securities/export?tickers={tickers}' },
    yahoo: {
      url: 'https://query1.finance.yahoo.com/v8/finance/chart/{symbol}?interval=1m&range=1d&includePrePost=true',
      symbols: 15,
      pauseMs: 1000,
      keepBars: 5,
    },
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

  // The first trading rule under test (runStockRuleReplay.mjs): a stock the gap scan lists is
  // bought when it breaks out of its first pullback. One setting, fixed before the first run
  // and not tuned on the result — it asks "is there anything here at all", nothing finer.
  rule: {
    // Listing filters replayed side by side (names from study.filters).
    filters: ['gap>=10% vol>=50k $1-20', 'gap>=20% vol>=100k $1-20'],
    // New-York clock: stocks are listed and bought inside this window only.
    from: '07:00',
    to: '11:00',
    // A pullback is a run of minute bars that do not break the high of the bar before them;
    // longer than this and the first pullback counts as failed.
    maxPullbackBars: 5,
    // Buy one tick above the last pullback bar's high, stop one tick under the pullback's low.
    tick: 0.01,
    // Distance from entry to stop in % of the entry price. Under the floor the costs eat the
    // trade, over the cap the stop is not a tight one.
    minRiskPct: 1.5,
    maxRiskPct: 8,
    // Target = this many times the risk.
    rewardRisk: 2,
    // Sold at the market after this long when neither stop nor target was reached.
    maxHoldMinutes: 30,
    // Cost per side in % of the price (fee + half the spread + slippage), replayed side by
    // side: minute bars hold no bid/ask, so the true figure is unknown until the recorder has
    // measured spreads. IB's fee alone is about 0.07–0.35% per side on a $100–500 position.
    costPctPerSide: [0, 0.25, 0.5],
  },

  // Share counts and normal daily trading (downloadStockFloat.mjs, floatData.js) — what the
  // "few shares, many times the normal volume" filter needs. Shares OUTSTANDING from SEC
  // filings stand in for the float, which has no free source with a history.
  float: {
    conceptUrl: 'https://data.sec.gov/api/xbrl/companyconcept/CIK{cik}/{taxonomy}/{concept}.json',
    // Asked in this order; the count with the latest period wins. The cover page is the newer
    // one where a company tags it; companies with several share classes often do not, and the
    // balance sheet is the only count. `splitsAfter`: floatData.sharesAsOf.
    concepts: [
      { taxonomy: 'dei', concept: 'EntityCommonStockSharesOutstanding', splitsAfter: 'end' },
      { taxonomy: 'us-gaap', concept: 'CommonStockSharesOutstanding', splitsAfter: 'filed' },
    ],
    // The next concept is asked for only when the one before has no count this recent before
    // the last stored morning: a company that reports every quarter costs the SEC one request,
    // not two. 120 days = one quarter plus the time a quarterly report takes to arrive.
    currentWithinDays: 120,
    // The download saves what it has after this many companies, so a stopped run asks
    // nobody twice.
    saveEvery: 100,
    // A count older than this is not used. A company that reports once a year (form 20-F,
    // due four months after the year ends) is up to 16 months behind just before its next one.
    maxAgeDays: 550,
    // Splits are downloaded from this long before the first stored morning, so that a count
    // of the oldest age allowed can still be carried through every split since.
    splitLookbackDays: 600,
    // Daily bars from this long before the first stored morning: enough market days for
    // `normalDays` before it.
    dailyLookbackDays: 45,
    // A normal day = the average of the last 20 market days (about a month), and at least
    // five of them since the stock's first stored bar.
    normalDays: 20,
    minNormalDays: 5,
  },

  // The push measurement (runStockPushStudy.mjs): what a listed stock did after it closed a
  // minute bar at a new high of the day, split by share count and by how unusual the day's
  // trading is. A measuring stick, not a rule — every number below was fixed on 2026-12-28
  // before the first run with share counts and is not tuned on the result.
  push: {
    // Listing filter (name from study.filters) and the New-York window pushes are taken from.
    filter: 'gap>=10% vol>=50k $1-20',
    from: '07:00',
    to: '11:00',
    // A push starts with the first new-high close after this many minutes without one.
    quietMinutes: 30,
    // Bought at the open of the next minute bar; no bar within this many minutes = too thin.
    maxEntryGapMinutes: 2,
    // Return after these many minutes, measured from the entry.
    marks: [5, 15, 30, 60],
    // Best and worst price within this many minutes.
    bestWorstMinutes: 30,
    // "It ran": the price reached +runPct % within runMinutes.
    runPct: 20,
    runMinutes: 120,
    // One generic trade to score every push the same way: stop, target, and a sale at the
    // market after bracketMinutes. R = the stop distance. Costs are not taken off: at 0.25%
    // per side they are 0.125 R, at 0.5% per side 0.25 R.
    stopPct: 4,
    targetPct: 8,
    bracketMinutes: 60,
    // Mornings from this day on are the check set: looked at once, for what was written
    // down after the earlier mornings.
    checkFrom: '2026-11-25',
    // Buckets. Ross Cameron's own filter is the last one: few shares AND a day many times busier than normal.
    sharesEdges: [5e6, 20e6, 100e6],
    sharesNames: ['under 5M shares', '5-20M', '20-100M', 'over 100M'],
    // Dollars traded today up to the push ÷ dollars of a normal whole day.
    relVolEdges: [1, 5, 25],
    relVolNames: ['under 1x normal day', '1-5x', '5-25x', 'over 25x'],
    // Shares traded today up to the push ÷ shares outstanding.
    rotationEdges: [0.05, 0.25, 1],
    rotationNames: ['under 5% of all shares', '5-25%', '25-100%', 'over 100%'],
    primary: { maxShares: 20e6, minRelVol: 5 },
  },

  // The news measurement (runStockNewsStudy.mjs): what a stock did after a press release came
  // out in the pre-market, split by a grade Claude gave the headline without seeing a price.
  // Every number below was fixed on 2026-12-28 before the first run and is not tuned on the result.
  news: {
    // Press releases stamped in this New-York window. It ends half an hour before the open:
    // after the open the stored bars exist only for stocks that had gapped, so every score
    // stops at the open, and a later release would have next to nothing to be scored on.
    from: '04:00',
    to: '09:00',
    // The price paid, in dollars — the band of the gap scan's list.
    minPrice: 1,
    maxPrice: 20,
    // Bought at the open of the first minute bar that starts this long after the release's
    // time stamp. The stamp is to the minute and the recorder reads once a minute, so a bot
    // is one to two minutes behind the release.
    reactMinutes: 2,
    // No bar within this many minutes after that = too thin to buy.
    maxEntryGapMinutes: 5,
    // Scored like a push (the same generic trade), so the two studies read against each other.
    marks: [5, 15, 30, 60],
    bestWorstMinutes: 30,
    runPct: 20,
    runMinutes: 60,
    stopPct: 4,
    targetPct: 8,
    bracketMinutes: 60,
    // Mornings from this day on are the check set (see push.checkFrom).
    checkFrom: '2026-11-25',
    // How far the price paid is from the last close, in %.
    movedEdges: [0, 10],
    movedNames: ['below the last close', 'up 0-10%', 'up 10% or more'],
    // When the release was bought, in minutes before the open.
    toOpenEdges: [90, 150],
    toOpenNames: ['08:00-09:30', '07:00-08:00', '04:00-07:00'],
    // Headlines per file handed to a grader: small enough to be read with care in one go.
    gradeBatch: 300,
    // The grade under test: a release graded at least this is bought, the rest are not.
    primary: { minGrade: 2 },
  },
};
