/**
 * How many shares a company has and how much its stock trades on a normal day — both as
 * they were known BEFORE a given morning. Pure: no network, no disk.
 *
 * The share count is the number of shares OUTSTANDING from the company's own SEC filings.
 * It is not the float (the shares free to trade): the float leaves out what insiders and
 * large holders keep, is smaller, and has no free source with a history. Read every bucket
 * here as an upper bound of the float.
 *
 * No lookahead, in three places:
 *   - a count is used only when its filing is dated before the morning (`filed < date`; a
 *     filing dated the same day may have come out after the open);
 *   - splits are applied only up to the morning (`exDate <= date`);
 *   - normal trading is averaged over market days before the morning (`day < date`).
 */

const DAY_MS = 86_400_000;
const dayMs = (day) => Date.parse(`${day}T00:00:00Z`);

/**
 * A depositary share stands for several ordinary shares (or a fraction of one). The filings
 * count ordinary shares, so for these stocks the count says nothing about the traded line.
 */
export const isDepositary = (assetName = '') => /depositary/i.test(assetName);

/**
 * One answer of the SEC's company-concept API -> [[end, filed, shares], …], oldest filing
 * first. `end` is the day the count refers to, `filed` the day the filing is dated.
 */
export function shareFacts(body) {
  const seen = new Set();
  const facts = [];
  const list = body?.units?.shares;
  // Anything but a list of facts holds no count (the downloader reports such an answer).
  if (!Array.isArray(list)) return facts;
  for (const fact of list) {
    if (!(fact.val > 0) || !fact.end || !fact.filed) continue;
    const key = `${fact.end}|${fact.filed}|${fact.val}`;
    if (seen.has(key)) continue;
    seen.add(key);
    facts.push([fact.end, fact.filed, fact.val]);
  }
  return facts.sort((a, b) => a[1].localeCompare(b[1]) || a[0].localeCompare(b[0]));
}

/**
 * Alpaca's split lists -> symbol -> [{ exDate, factor }], factor = new shares per old share
 * (0.02 for a 1-for-50 reverse split, 10 for a 10-for-1).
 */
export function splitFactors(actions) {
  const bySymbol = new Map();
  for (const list of [actions?.reverse_splits, actions?.forward_splits]) {
    for (const split of list ?? []) {
      if (!(split.old_rate > 0 && split.new_rate > 0)) continue;
      if (!bySymbol.has(split.symbol)) bySymbol.set(split.symbol, []);
      bySymbol.get(split.symbol).push({ exDate: split.ex_date, factor: split.new_rate / split.old_rate });
    }
  }
  return bySymbol;
}

/**
 * The share count known before `date`: over every list, the count with the latest period
 * among the filings dated before `date`, carried through the splits since.
 *
 * `splitsAfter` says from when a list's counts need the splits applied. A cover-page count
 * is the literal number on its `end` day ('end'). A balance-sheet count is restated for a
 * split that happens before the report goes out, so only splits after `filed` are missing
 * from it ('filed').
 *
 * @param {{splitsAfter:'end'|'filed', facts:[string,string,number][]}[]} lists
 * @param {string} date 'YYYY-MM-DD'
 * @param {object} [o]
 * @param {{exDate:string, factor:number}[]} [o.splits] this stock's splits
 * @param {number} [o.maxAgeDays] a count whose period is older than this is not used
 * @returns {{shares:number, end:string, filed:string, ageDays:number}|null}
 */
export function sharesAsOf(lists, date, { splits = [], maxAgeDays = Infinity } = {}) {
  let best = null;
  for (const { splitsAfter, facts } of lists ?? []) {
    for (const [end, filed, count] of facts ?? []) {
      if (!(filed < date)) continue;
      if (!best || end > best.end || (end === best.end && filed > best.filed)) {
        best = { end, filed, count, since: splitsAfter === 'filed' ? filed : end };
      }
    }
  }
  if (!best) return null;
  const ageDays = Math.round((dayMs(date) - dayMs(best.end)) / DAY_MS);
  if (ageDays > maxAgeDays) return null;
  let shares = best.count;
  for (const split of splits) {
    if (split.exDate > best.since && split.exDate <= date) shares *= split.factor;
  }
  return { shares, end: best.end, filed: best.filed, ageDays };
}

/**
 * Average dollars traded per market day over the `days` market days before `date`. A day
 * without a bar is a day without a trade and counts as zero — leaving it out would make a
 * thin stock look busier than it is. Dollars rather than shares: a split changes the share
 * volume overnight and leaves the dollars alone.
 *
 * Days before the stock's first stored bar are not counted (a new listing has no zeros
 * before it); with fewer than `minDays` market days left there is no normal day to compare
 * with, and the answer is null.
 *
 * @param {[string, number, number][]} rows [day, shares traded, average price], ascending
 * @param {string[]} marketDays every market day of the stored range, ascending
 */
export function normalDailyDollars(rows, marketDays, date, { days, minDays }) {
  if (!rows?.length) return null;
  let end = marketDays.length;
  while (end > 0 && marketDays[end - 1] >= date) end--;
  const window = marketDays.slice(Math.max(0, end - days), end).filter((day) => day >= rows[0][0]);
  if (window.length < minDays) return null;
  let dollars = 0;
  for (const [day, volume, price] of rows) {
    if (day >= window[0] && day < date) dollars += volume * price;
  }
  return dollars / window.length;
}

/** The name of the bucket `value` falls in: names[i] holds edges[i-1] <= value < edges[i]. */
export function bucketOf(value, edges, names) {
  const i = edges.findIndex((edge) => value < edge);
  return names[i === -1 ? edges.length : i];
}
