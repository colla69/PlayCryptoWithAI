/**
 * SEC EDGAR company records -> filings as stored items (newsStore.js). Pure: no network, no disk.
 *
 * A company record (data.sec.gov/submissions/CIK##########.json) holds the company's filings
 * as parallel arrays, newest first: `filings.recent` (the latest 1,000) and, for older ones,
 * the page files named in `filings.files`, which hold the same arrays at their top level.
 *
 * `acceptanceDateTime` is the moment EDGAR accepted the filing and made it public. It is real
 * UTC — checked 2026-12-28 against a filing's index page (16:30:40 New York on the page,
 * 21:30:40Z in the record) and against the spread of hours (nothing in EDGAR's closed hours,
 * 22:00-06:00 New York). `filingDate` is not that: a filing accepted after 17:30 New York is
 * dated the next business day, so it is never earlier than the acceptance day.
 */

/** The SEC writes a share class with a dash (BRK-B), our asset list with a dot (BRK.B). */
export const secTickerToSymbol = (ticker) => ticker.replace(/-/g, '.');

/** A company number as the record's file name writes it: ten digits. */
export const padCik = (cik) => String(cik).padStart(10, '0');

/**
 * @param {{cik_str:number|string, ticker:string}[]} tickerRows the values of company_tickers.json
 * @param {Iterable<string>} symbols the symbols we follow
 * @returns {Map<string, string[]>} company number (ten digits) -> our symbols of that company
 */
export function symbolsByCik(tickerRows, symbols) {
  const wanted = new Set(symbols);
  const byCik = new Map();
  for (const row of tickerRows) {
    const symbol = secTickerToSymbol(row.ticker);
    if (!wanted.has(symbol)) continue;
    const cik = padCik(row.cik_str);
    if (!byCik.has(cik)) byCik.set(cik, []);
    if (!byCik.get(cik).includes(symbol)) byCik.get(cik).push(symbol);
  }
  return byCik;
}

/**
 * The filings of one block of arrays that EDGAR accepted in [fromMs, toMs).
 * `items` are the 8-K item numbers ('2.02,9.01'); other forms leave it empty.
 * @returns {{id:string, t:number, symbols:string[], headline:string, form:string, items:string, filed:string}[]}
 */
export function filingsInBlock(block, symbols, fromMs, toMs) {
  const found = [];
  const count = block?.accessionNumber?.length ?? 0;
  for (let i = 0; i < count; i++) {
    const t = Date.parse(block.acceptanceDateTime[i]);
    if (!(t >= fromMs && t < toMs)) continue;
    const form = block.form[i];
    const items = block.items?.[i] ?? '';
    found.push({
      id: block.accessionNumber[i],
      t,
      symbols: [...symbols],
      headline: items ? `${form} ${items}` : form,
      form,
      items,
      filed: block.filingDate[i],
    });
  }
  return found;
}

/**
 * Names of the page files that can still hold filings accepted on `fromDay` (UTC) or later.
 * None when the record's `recent` block already reaches back before that day.
 */
export function olderPages(record, fromDay) {
  const dates = record?.filings?.recent?.filingDate ?? [];
  const oldest = dates.reduce((min, date) => (min === null || date < min ? date : min), null);
  // A filing is dated on or after the day it was accepted, so a block whose oldest filing date
  // lies before `fromDay` holds everything accepted since.
  if (oldest === null || oldest < fromDay) return [];
  return (record.filings.files ?? []).filter((page) => page.filingTo >= fromDay).map((page) => page.name);
}
