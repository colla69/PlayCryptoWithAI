/**
 * The news measurement: what a stock did after a press release about it came out in the
 * pre-market — bought a minute or two later, the way a bot that reads the release would.
 *
 *   release   a press release naming exactly one stock, stamped inside [fromMs, toMs)
 *   entry     the open of the first minute bar starting `reactMinutes` after the stamp; no
 *             such bar within `maxEntryGapMinutes` = too thin; a price outside the band = left out
 *   score     pushStudy.scoreEntry() on the bars BEFORE the open only. After the open the
 *             stored bars exist only for stocks that had gapped by then — reading them would
 *             score the winners for longer than the rest.
 *
 * Forward-looking by design: the score reads the bars after the release. Nothing here may be
 * imported by a scan or a trading decision.
 */
import { BAR, BAR_MS, sessionBars, effectivePrevClose } from './gapScan.js';
import { scoreEntry } from './pushStudy.js';

/**
 * Every scored press release of one stored morning.
 *
 * @param {object} morning a stored morning (morningStore.js)
 * @param {object[]} items press releases { id, t (UTC ms), symbols, headline, … }
 * @param {object} p
 * @param {number} p.fromMs releases stamped in [fromMs, toMs)
 * @param {number} p.toMs
 * @param {(symbol:string)=>boolean} [p.keep] e.g. ordinary shares only
 * @param {object} p.settings config.news
 * @returns {{events: object[], left: {severalStocks:number, notStored:number, thin:number,
 *   price:number, repeat:number}}}
 *   event: { symbol, at (the first release's stamp), items (the releases bought on this bar,
 *   more than one when they came out together), minutesToOpen, movedPct (price paid against
 *   the last close, null without one), entry, entryAt, fwd, best, worst, bestRun, bracketR }
 *   left: releases that gave no event, by reason — repeat = the stock was already bought on
 *   an earlier release and that trade was still running.
 */
export function releaseEvents(morning, items, { fromMs, toMs, keep = () => true, settings }) {
  const { preOpen, open } = morning.session;
  const left = { severalStocks: 0, notStored: 0, thin: 0, price: 0, repeat: 0 };
  const bySymbol = new Map();
  for (const item of items) {
    if (item.t < fromMs || item.t >= toMs) continue;
    if (item.symbols.length !== 1) {
      left.severalStocks++;
      continue;
    }
    const [symbol] = item.symbols;
    if (!morning.symbols[symbol] || !keep(symbol)) {
      left.notStored++;
      continue;
    }
    if (!bySymbol.has(symbol)) bySymbol.set(symbol, []);
    bySymbol.get(symbol).push(item);
  }

  const events = [];
  for (const [symbol, releases] of bySymbol) {
    const stored = morning.symbols[symbol];
    const bars = sessionBars(stored, preOpen).filter((bar) => bar[BAR.T] * 1000 < open);
    const prevClose = effectivePrevClose(stored);
    let last = null;
    for (const item of [...releases].sort((a, b) => a.t - b.t)) {
      const earliest = item.t + settings.reactMinutes * BAR_MS;
      const first = bars.findIndex((bar) => bar[BAR.T] * 1000 >= earliest);
      if (first < 0 || bars[first][BAR.T] * 1000 > earliest + settings.maxEntryGapMinutes * BAR_MS) {
        left.thin++;
        continue;
      }
      const entryAt = bars[first][BAR.T] * 1000;
      if (last && entryAt === last.entryAt) {
        last.items.push(item);
        continue;
      }
      if (last && entryAt < last.entryAt + settings.bracketMinutes * BAR_MS) {
        left.repeat++;
        continue;
      }
      const entry = bars[first][BAR.O];
      if (entry < settings.minPrice || entry > settings.maxPrice) {
        left.price++;
        continue;
      }
      last = {
        symbol,
        at: item.t,
        items: [item],
        minutesToOpen: (open - entryAt) / BAR_MS,
        movedPct: prevClose === null ? null : (entry / prevClose - 1) * 100,
        ...scoreEntry(bars, first, settings),
      };
      events.push(last);
    }
  }
  return { events, left };
}
