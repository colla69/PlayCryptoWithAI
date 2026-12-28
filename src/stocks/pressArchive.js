/**
 * StockTitan's daily archive page -> press releases. One page holds every release of one
 * New-York day, newest first, as "news-row" blocks; the "Trending" block above the list uses
 * other markup and is not read.
 *
 *   Release = { id, t, symbols, exchanges, headline, url, tags, impact, sentiment }
 *
 * `t` is the time the page prints for the release, to the minute. `impact` and `sentiment` are
 * the site's own 1-5 ratings; whether they are set at publication or later is not known, so
 * they must not be treated as known at `t` without checking.
 */

const ROW_START = /<div class="(?:[^"]*\s)?news-row(?:\s[^"]*)?">/g;
const TIME = /<time datetime="([^"]+)"/;
const LINK = /<a href="([^"]+)"[^>]*class="[^"]*\bfeed-link\b[^"]*"[^>]*>([\s\S]*?)<\/a>/;
const TICKER = /class="feed-ticker"[^>]*>\s*<span[^>]*>([^<]+)<\/span>\s*(?::\s*([^<]*))?<\/a>/g;
const TAG = /<span class="badge tag[^"]*">\s*(?:<a[^>]*>)?([^<]+)/g;
const LEVEL = (name) => new RegExp(`class="${name}-bar" data-level="(\\d+)"`);
const PAGE_DAY = /<input type="date"[^>]*\bvalue="(\d{4}-\d{2}-\d{2})"/;

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decode(text) {
  return text
    .replace(/<[^>]+>/g, '')
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&([a-z]+);/gi, (whole, name) => ENTITIES[name.toLowerCase()] ?? whole)
    .replace(/\s+/g, ' ')
    .trim();
}

/** The day the page says it shows, or null when it is not an archive page. */
export function pressPageDay(html) {
  return html.match(PAGE_DAY)?.[1] ?? null;
}

/**
 * @param {string} html an archive page
 * @param {string} [origin] prefix for the release links, which the page gives as paths
 * @returns {{ rows: number, items: object[] }} `rows` = blocks found; fewer items than rows
 *   means a block could not be read and the markup has changed
 */
export function parsePressPage(html, origin = '') {
  const starts = [...html.matchAll(ROW_START)].map((match) => match.index);
  const items = [];
  starts.forEach((start, i) => {
    const block = html.slice(start, starts[i + 1] ?? html.length);
    // The last block runs on into the page footer: stop at the row's own closing element.
    const end = block.indexOf('news-list-actions');
    const row = end >= 0 ? block.slice(0, end) : block;
    const t = Date.parse(row.match(TIME)?.[1] ?? '');
    const link = row.match(LINK);
    if (!Number.isFinite(t) || !link) return;
    const tickers = [...row.matchAll(TICKER)];
    const url = origin + link[1];
    items.push({
      id: url,
      t,
      symbols: tickers.map((match) => match[1].trim()),
      exchanges: tickers.map((match) => (match[2] ?? '').trim()),
      headline: decode(link[2]),
      url,
      tags: [...row.matchAll(TAG)].map((match) => decode(match[1])).filter(Boolean),
      impact: Number(row.match(LEVEL('impact'))?.[1] ?? 0) || null,
      sentiment: Number(row.match(LEVEL('sentiment'))?.[1] ?? 0) || null,
    });
  });
  return { rows: starts.length, items: items.sort((a, b) => a.t - b.t) };
}
