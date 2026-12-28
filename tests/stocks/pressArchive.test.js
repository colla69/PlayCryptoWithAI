/**
 * Press releases: the archive page parser and the store read by New-York days.
 * A parser that silently drops rows, or a store that reads the wrong calendar day, would show
 * up in the lead-time study as "no headline" — the result it is most likely to be trusted on.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { parsePressPage, pressPageDay } from '../../src/stocks/pressArchive.js';
import { SOURCES, writeNewsDay, readNewsRange, hasCompleteNewsDay } from '../../src/stocks/newsStore.js';

const row = ({ time, tickers, href, title, tags = '', impact = 2, sentiment = 3 }) => `
<div class="d-flex py-2 news-row feed-border-gradient rounded my-2"><div class="news-row-left-group align-items-center">
<div class="news-indicators"><div class="impact-bar" data-level="${impact}" role="img"></div>
<div class="sentiment-bar" data-level="${sentiment}" role="img"></div></div></div>
<div class="news-feed-content"><div class="news-header"><div class="news-row-datetime">
${time ? `<time datetime="${time}" data-tz-format="date-full">12/22/2026</time> <time datetime="${time}" class="news-row-date">x</time>` : ''}</div>
<div class="news-list-tickers">${tickers.map(([symbol, exchange]) => `<a href="/news/${symbol}/" class="feed-ticker"><span class="symbol-link notranslate">${symbol}</span> : ${exchange}</a>`).join(' ')}</div></div>
<div class="feed-news-title"><a href="${href}" class="text-gray-dark feed-link">${title}</a></div>
<div class="news-list-tags notranslate">${tags}</div><div class="news-list-actions"><i data-row="0"></i></div></div></div>`;

const page = (rows) => `<html><body>
<input type="date" id="historical-date-picker" class="form-control" value="2026-12-22" min="2020-04-23" max="2026-12-28">
<div class="trending"><h2>Trending News</h2><a href="/news/ZZZ/trending-item.html" class="trending-link">Trending item</a></div>
${rows.join('\n')}
<div class="archive-date-container"><span class="badge tag"><a href="/news/footer.html">footer tag</a></span></div></body></html>`;

const LATE = row({
  time: '2026-12-22T22:00:00Z', tickers: [['BAM', 'NYSE']], href: '/news/BAM/arc-light.html',
  title: 'Arc Light &amp; Co. raises $1 billion', tags: '<span class="badge tag"><a href="/news/acquisitions.html">acquisition</a></span>', impact: 4, sentiment: 5,
});
const EARLY = row({
  time: '2026-12-22T12:02:00Z', tickers: [['ALKEF', 'OTC'], ['ALKRY', 'OTC']], href: '/news/ALKEF/results.html',
  title: 'Alkane&#39;s results', tags: ' <span class="badge tag-special">penny stock</span>',
});

test('the page gives every row, oldest first, and the trending block is not read', () => {
  const { rows, items } = parsePressPage(page([LATE, EARLY]), 'https://example.test');
  assert.equal(rows, 2);
  assert.deepEqual(items, [
    {
      id: 'https://example.test/news/ALKEF/results.html',
      t: Date.parse('2026-12-22T12:02:00Z'),
      symbols: ['ALKEF', 'ALKRY'],
      exchanges: ['OTC', 'OTC'],
      headline: "Alkane's results",
      url: 'https://example.test/news/ALKEF/results.html',
      tags: ['penny stock'],
      impact: 2,
      sentiment: 3,
    },
    {
      id: 'https://example.test/news/BAM/arc-light.html',
      t: Date.parse('2026-12-22T22:00:00Z'),
      symbols: ['BAM'],
      exchanges: ['NYSE'],
      headline: 'Arc Light & Co. raises $1 billion',
      url: 'https://example.test/news/BAM/arc-light.html',
      tags: ['acquisition'], // the footer's tag after the last row is not the row's
      impact: 4,
      sentiment: 5,
    },
  ]);
});

test('a row that cannot be read shows as fewer items than rows', () => {
  const broken = row({ time: '', tickers: [['XYZ', 'Nasdaq']], href: '/news/XYZ/a.html', title: 'No time' });
  const { rows, items } = parsePressPage(page([LATE, broken]));
  assert.equal(rows, 2);
  assert.equal(items.length, 1);
});

test('the page names its day; any other page does not', () => {
  assert.equal(pressPageDay(page([])), '2026-12-22');
  assert.equal(pressPageDay('<html><body>Access denied</body></html>'), null);
  assert.deepEqual(parsePressPage(page([])), { rows: 0, items: [] });
});

test('press days are New-York days: completeness and range follow that calendar', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stocks-press-'));
  const source = SOURCES.press;
  const item = (id, time) => ({ id, t: Date.parse(time), symbols: ['ABC'], headline: id });

  // 03:00 UTC on the 23rd is 22:00 on the 22nd in New York: it sits on the 22nd's page.
  const evening = item('evening', '2026-12-23T03:00:00Z');
  writeNewsDay(dir, '2026-12-22', [item('morning', '2026-12-22T12:00:00Z'), evening], Date.parse('2026-12-23T05:00:00Z'), source);
  writeNewsDay(dir, '2026-12-23', [item('next', '2026-12-23T13:00:00Z')], Date.parse('2026-12-24T04:00:00Z'), source);

  assert.equal(hasCompleteNewsDay(dir, '2026-12-22', source), true); // fetched at 00:00 New York the next day
  assert.equal(hasCompleteNewsDay(dir, '2026-12-23', source), false); // fetched at 23:00 New York the same day
  assert.equal(hasCompleteNewsDay(dir, '2026-12-22'), false); // the Alpaca folder holds nothing

  const range = readNewsRange(dir, Date.parse('2026-12-22T21:00:00Z'), Date.parse('2026-12-23T14:30:00Z'), source);
  assert.deepEqual(range.map((entry) => entry.id), ['evening', 'next']);

  // A window ending at 04:00 UTC on the 23rd (23:00 New York on the 22nd) needs the 22nd only.
  const sameDay = readNewsRange(dir, Date.parse('2026-12-22T10:00:00Z'), Date.parse('2026-12-23T04:00:00Z'), source);
  assert.deepEqual(sameDay.map((entry) => entry.id), ['morning', 'evening']);

  assert.throws(
    () => readNewsRange(dir, Date.parse('2026-12-21T21:00:00Z'), Date.parse('2026-12-22T14:30:00Z'), source),
    /press for 2026-12-21 is not stored: run src\/scripts\/downloadStockPress\.mjs/,
  );
  fs.rmSync(dir, { recursive: true, force: true });
});
