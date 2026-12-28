/**
 * SEC filings: company records -> stored items.
 * A filing stamped on the wrong clock, or a company whose older pages are not read, would show
 * up in the lead-time study as a filing that came "after" the move or not at all.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { symbolsByCik, filingsInBlock, olderPages, padCik, secTickerToSymbol } from '../../src/stocks/secFilings.js';
import { SOURCES, writeNewsDay, readNewsRange } from '../../src/stocks/newsStore.js';

const block = (rows) => ({
  accessionNumber: rows.map((row) => row.id),
  filingDate: rows.map((row) => row.filed),
  acceptanceDateTime: rows.map((row) => row.accepted),
  form: rows.map((row) => row.form),
  items: rows.map((row) => row.items ?? ''),
});

test('company numbers are matched to our symbols, share classes included', () => {
  const rows = [
    { cik_str: 1067983, ticker: 'BRK-B', title: 'Berkshire' },
    { cik_str: 1067983, ticker: 'BRK-A', title: 'Berkshire' },
    { cik_str: 320193, ticker: 'AAPL', title: 'Apple' },
    { cik_str: 999, ticker: 'NOTOURS', title: 'Not followed' },
  ];
  const byCik = symbolsByCik(rows, ['AAPL', 'BRK.A', 'BRK.B', 'ZZZZ']);
  assert.equal(secTickerToSymbol('BRK-B'), 'BRK.B');
  assert.equal(padCik(320193), '0000320193');
  assert.deepEqual([...byCik.keys()].sort(), ['0000320193', '0001067983']);
  assert.deepEqual(byCik.get('0001067983'), ['BRK.B', 'BRK.A']);
  assert.deepEqual(byCik.get('0000320193'), ['AAPL']);
});

test('a filing is stamped with the moment EDGAR made it public, in real UTC', () => {
  const fromMs = Date.parse('2026-11-09T00:00:00Z');
  const toMs = Date.parse('2026-11-11T00:00:00Z');
  const items = filingsInBlock(block([
    // Accepted 20:05 New York on the 10th = 01:05 UTC on the 11th: outside the range, although dated inside.
    { id: 'c', filed: '2026-11-11', accepted: '2026-11-11T01:05:00.000Z', form: '8-K', items: '8.01' },
    // Accepted 16:30:40 New York = 21:30:40 UTC.
    { id: 'b', filed: '2026-11-09', accepted: '2026-11-09T21:30:40.000Z', form: '8-K', items: '2.02,9.01' },
    { id: 'a', filed: '2026-11-09', accepted: '2026-11-09T11:00:00.000Z', form: '4' },
    { id: 'old', filed: '2026-11-06', accepted: '2026-11-06T21:00:00.000Z', form: '10-Q' },
  ]), ['AAPL'], fromMs, toMs);

  assert.deepEqual(items.map((item) => item.id), ['b', 'a']);
  assert.equal(items[0].t, Date.UTC(2026, 10, 9, 21, 30, 40));
  assert.deepEqual(items[0], {
    id: 'b', t: Date.UTC(2026, 10, 9, 21, 30, 40), symbols: ['AAPL'], headline: '8-K 2.02,9.01',
    form: '8-K', items: '2.02,9.01', filed: '2026-11-09',
  });
  assert.equal(items[1].headline, '4');
  assert.deepEqual(filingsInBlock(undefined, ['AAPL'], fromMs, toMs), []);
});

test('older pages are read only when the newest block does not reach back far enough', () => {
  const files = [
    { name: 'CIK1-submissions-002.json', filingFrom: '2026-01-02', filingTo: '2026-06-30' },
    { name: 'CIK1-submissions-001.json', filingFrom: '2026-07-01', filingTo: '2026-10-14' },
  ];
  const record = (oldest) => ({
    filings: { recent: block([{ id: 'x', filed: '2026-12-01' }, { id: 'y', filed: oldest }]), files },
  });
  // The block reaches back before the first day asked for: it holds everything since.
  assert.deepEqual(olderPages(record('2026-09-20'), '2026-09-25'), []);
  // It ends inside the range: every page that can hold a later filing is read, the others not.
  assert.deepEqual(olderPages(record('2026-10-15'), '2026-09-25'), ['CIK1-submissions-001.json']);
  // It ends on the first day itself: more filings of that day may sit on the page before.
  assert.deepEqual(olderPages(record('2026-09-25'), '2026-09-25'), ['CIK1-submissions-001.json']);
  assert.deepEqual(olderPages({ filings: { recent: block([]), files } }, '2026-09-25'), []);
});

test('filings are stored and read back by UTC day', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stocks-filings-'));
  const source = SOURCES.filings;
  const item = (id, iso) => ({ id, t: Date.parse(iso), symbols: ['AAPL'], headline: '8-K', form: '8-K', items: '', filed: iso.slice(0, 10) });
  const downloaded = Date.parse('2026-11-11T12:00:00Z');
  writeNewsDay(dir, '2026-11-09', [item('a', '2026-11-09T21:30:40Z')], downloaded, source);
  writeNewsDay(dir, '2026-11-10', [item('b', '2026-11-10T00:30:00Z'), item('c', '2026-11-10T23:59:00Z')], downloaded, source);

  assert.ok(fs.existsSync(path.join(dir, 'filings', '2026-11-09.json.gz')));
  const got = readNewsRange(dir, Date.parse('2026-11-09T21:00:00Z'), Date.parse('2026-11-10T12:00:00Z'), source);
  assert.deepEqual(got.map((entry) => entry.id), ['a', 'b']);
  assert.throws(
    () => readNewsRange(dir, Date.parse('2026-11-10T00:00:00Z'), Date.parse('2026-11-11T12:00:00Z'), source),
    /filings for 2026-11-11 is not stored: run src\/scripts\/downloadStockFilings\.mjs/,
  );
  fs.rmSync(dir, { recursive: true, force: true });
});
