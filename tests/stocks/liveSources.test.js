/**
 * The live recorder: what it reads from each source and how it stores it.
 * A recorded morning is the only copy there will ever be — these sources keep no history — so
 * a price stored on the wrong clock, a window that misses the pre-market on a summer day, or a
 * second recorder writing into the same day would spoil data that cannot be fetched again.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import config from '../../config/stocks.js';
import {
  recordingWindow, parseScreener, parsePressFeed, parseCnbc, parseYahoo, parseTradernet, quoteShortlist,
} from '../../src/stocks/liveSources.js';
import {
  appendLive, readLive, listLiveDays, compressFinishedDays, takeLock, releaseLock, liveDayDir,
} from '../../src/stocks/liveStore.js';

const iso = (ms) => new Date(ms).toISOString();

test('the recording window follows the New-York clock, winter and summer', () => {
  const winter = recordingWindow(Date.parse('2026-12-29T12:00:00Z'), config);
  assert.equal(winter.day, '2026-12-29');
  assert.equal(winter.isWeekday, true);
  assert.equal(iso(winter.fromMs), '2026-12-29T09:00:00.000Z');
  assert.equal(iso(winter.openMs), '2026-12-29T14:30:00.000Z');
  assert.equal(iso(winter.toMs), '2026-12-29T16:30:00.000Z');

  const summer = recordingWindow(Date.parse('2027-07-06T12:00:00Z'), config);
  assert.equal(iso(summer.fromMs), '2027-07-06T08:00:00.000Z');
  assert.equal(iso(summer.openMs), '2027-07-06T13:30:00.000Z');

  // The day is New York's: 02:00 UTC on Tuesday is still Monday evening there.
  assert.equal(recordingWindow(Date.parse('2026-12-29T02:00:00Z'), config).day, '2026-12-28');
  assert.equal(recordingWindow(Date.parse('2027-01-02T15:00:00Z'), config).isWeekday, false);
  assert.equal(recordingWindow(Date.parse('2027-01-03T15:00:00Z'), config).isWeekday, false);
});

test('the screener rows are read out of the page, and a page without them is told apart', () => {
  const rows = [
    { display: 'BDAI', pre_price: '1.31', pre_change_pct: '-0.758', reg_price: '2.64' },
    { display: 'COOT', pre_price: '', pre_change_pct: '', reg_price: '0.42' },
  ];
  const escaped = JSON.stringify(JSON.stringify(rows)).slice(1, -1);
  const html = `<script>self.__next_f.push([1,"{\\"total\\":5574,\\"rows\\":${escaped},\\"page\\":1}"])</script>`;
  assert.deepEqual(parseScreener(html), { rows, total: 5574 });
  assert.equal(parseScreener('<html>Just a moment...</html>'), null);
});

test('a press release carries its symbol and the time the feed stamps on it', () => {
  const xml = `<rss><channel>
    <item><title><![CDATA[Acme Reports Q4 & Raises Outlook]]></title>
      <link>https://www.stocktitan.net/news/ACME/acme-reports-q4-abc.html</link>
      <guid>https://www.stocktitan.net/news/ACME/acme-reports-q4-abc.html</guid>
      <pubDate>Tue, 29 Dec 2026 08:01:00 -0500</pubDate></item>
    <item><title>No date</title><link>https://www.stocktitan.net/news/XYZ/x.html</link></item>
  </channel></rss>`;
  const items = parsePressFeed(xml);
  assert.equal(items.length, 1);
  assert.deepEqual(items[0].symbols, ['ACME']);
  assert.equal(items[0].headline, 'Acme Reports Q4 & Raises Outlook');
  assert.equal(iso(items[0].t), '2026-12-29T13:01:00.000Z');
});

test('a CNBC quote keeps the pre-market trade apart from the regular one, each with its own stamp', () => {
  const quote = {
    symbol: 'BDAI', last: '1,302.61', last_time: '2026-12-28T12:07:38.501-0500', volume: '39,621,550',
    previous_day_closing: '1.32', realTime: 'true', curmktstatus: 'REG_MKT',
    ExtendedMktQuote: { type: 'PRE_MKT', last: '1.31', last_time: '2026-12-28T07:52:36.313-0500', volume: '4,493' },
  };
  // One symbol comes back as an object, several as a list.
  const [row] = parseCnbc({ FormattedQuoteResult: { FormattedQuote: quote } });
  assert.equal(row.last, 1302.61);
  assert.equal(iso(row.t), '2026-12-28T17:07:38.501Z');
  assert.equal(row.volume, 39621550);
  assert.equal(row.realTime, true);
  assert.deepEqual(row.ext, { type: 'PRE_MKT', last: 1.31, t: Date.parse('2026-12-28T12:52:36.313Z'), volume: 4493 });

  const list = parseCnbc({ FormattedQuoteResult: { FormattedQuote: [quote, { symbol: 'NOPE', code: 1 }] } });
  assert.deepEqual(list.map((entry) => entry.symbol), ['BDAI']);
  assert.deepEqual(parseCnbc({}), []);
});

test('a Yahoo answer keeps the last minute bars that hold a trade', () => {
  const body = {
    chart: {
      result: [{
        meta: { symbol: 'BDAI', regularMarketPrice: 2.61, regularMarketTime: 1798480351, regularMarketVolume: 100, chartPreviousClose: 1.32 },
        timestamp: [60, 120, 180, 240],
        indicators: { quote: [{ open: [1, 2, null, 4], high: [1, 2, null, 4], low: [1, 2, null, 4], close: [1, 2, null, 4], volume: [10, 20, null, 40] }] },
      }],
    },
  };
  const quote = parseYahoo(body, 2);
  assert.equal(quote.t, 1798480351000);
  assert.equal(quote.prevClose, 1.32);
  // The minute without a trade is dropped before the last two are taken.
  assert.deepEqual(quote.bars, [[120, 2, 2, 2, 2, 20], [240, 4, 4, 4, 4, 40]]);
  assert.equal(parseYahoo({ chart: { result: null, error: { code: 'Not Found' } } }), null);
});

test('a Tradernet row loses the .US of its ticker and keeps trade and bid/ask stamps', () => {
  const rows = parseTradernet([{ c: 'AOMC.US', ltp: 13, ltt: '2026-12-28T12:51:12', bbp: 12.85, bbt: 'x', bap: 13.08, bat: 'y', vol: 5, pp: 12 }, {}]);
  assert.deepEqual(rows, [{ symbol: 'AOMC', ltp: 13, ltt: '2026-12-28T12:51:12', bbp: 12.85, bbt: 'x', bap: 13.08, bat: 'y', vol: 5, pp: 12 }]);
  assert.deepEqual(parseTradernet({ error: 'nope' }), []);
});

test('the short list is the first movers above the price floor, then the newest press names', () => {
  const now = Date.parse('2026-12-29T13:00:00Z');
  const movers = [
    { display: 'AAA', pre_price: '4.20', reg_price: '0.50' },
    { display: 'PENNY', pre_price: '0.42', reg_price: '3.00' },
    { display: 'BRK.B', pre_price: '500', reg_price: '500' },
    { display: 'BBB', pre_price: '2.00', reg_price: '2.00' },
    { display: 'CCC', pre_price: '9.00', reg_price: '9.00' },
  ];
  const press = [
    { t: now - 5 * 60_000, symbols: ['OLD'] },
    { t: now - 1 * 60_000, symbols: ['NEW', 'AAA'] },
    { t: now - 3 * 60_000, symbols: ['MID'] },
    { t: now - 45 * 60_000, symbols: ['STALE'] },
    { t: now + 60_000, symbols: ['FUTURE'] },
  ];
  const quotes = { movers: 2, minPrice: 1, pressNames: 2, pressMinutes: 30 };
  // Pre-market: the pre-market price decides the floor; the class share's dot is not askable.
  assert.deepEqual(quoteShortlist(movers, 'pre', press, now, quotes), ['AAA', 'BBB', 'NEW', 'MID']);
  // Regular session: the other price column, so the list differs.
  assert.deepEqual(quoteShortlist(movers, 'reg', press, now, quotes), ['PENNY', 'BBB', 'NEW', 'AAA']);
  assert.deepEqual(quoteShortlist([], 'pre', [], now, quotes), []);
});

test('records are appended, read back in order, and survive the nightly compression', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stocks-live-'));
  appendLive(dir, '2026-12-28', 'movers', { at: 1 });
  appendLive(dir, '2026-12-28', 'movers', { at: 2 });
  appendLive(dir, '2026-12-29', 'movers', { at: 3 });
  assert.deepEqual(readLive(dir, '2026-12-28', 'movers'), [{ at: 1 }, { at: 2 }]);
  assert.deepEqual(readLive(dir, '2026-12-28', 'press'), []);
  assert.deepEqual(listLiveDays(dir), ['2026-12-28', '2026-12-29']);

  // Only days before today are compressed; today's file is still being written.
  assert.equal(compressFinishedDays(dir, '2026-12-29'), 1);
  assert.ok(fs.existsSync(path.join(liveDayDir(dir, '2026-12-28'), 'movers.jsonl.gz')));
  assert.ok(!fs.existsSync(path.join(liveDayDir(dir, '2026-12-28'), 'movers.jsonl')));
  assert.ok(fs.existsSync(path.join(liveDayDir(dir, '2026-12-29'), 'movers.jsonl')));
  assert.deepEqual(readLive(dir, '2026-12-28', 'movers'), [{ at: 1 }, { at: 2 }]);

  // A late record for a compressed day is kept, and the next compression merges it in.
  appendLive(dir, '2026-12-28', 'movers', { at: 2.5 });
  assert.deepEqual(readLive(dir, '2026-12-28', 'movers'), [{ at: 1 }, { at: 2 }, { at: 2.5 }]);
  assert.equal(compressFinishedDays(dir, '2026-12-29'), 1);
  assert.deepEqual(readLive(dir, '2026-12-28', 'movers'), [{ at: 1 }, { at: 2 }, { at: 2.5 }]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('only one recorder may run for a day, and a dead one is replaced', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stocks-live-'));
  const day = '2026-12-29';
  const other = 99_999_999; // above any process id the system hands out: never running
  assert.equal(takeLock(dir, day), true);
  assert.equal(takeLock(dir, day), true, 'the holder itself may ask again');
  assert.equal(takeLock(dir, day, other), false, 'this process holds it and is alive');

  // A lock left behind by a recorder that died is taken over.
  fs.writeFileSync(path.join(liveDayDir(dir, day), 'recorder.pid'), String(other));
  assert.equal(takeLock(dir, day), true);

  // Releasing is the holder's business only.
  releaseLock(dir, day, other);
  assert.ok(fs.existsSync(path.join(liveDayDir(dir, day), 'recorder.pid')));
  releaseLock(dir, day);
  assert.ok(!fs.existsSync(path.join(liveDayDir(dir, day), 'recorder.pid')));
  fs.rmSync(dir, { recursive: true, force: true });
});
