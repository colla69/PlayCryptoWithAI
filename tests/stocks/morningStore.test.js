/**
 * Stocks data on disk, and New York session times. The data folder must never resolve inside
 * the checkout from a test process — the live crypto container mounts this checkout.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  stocksDataDir, compactBar, writeMorning, readMorning, hasMorning, listMornings, writeJson, readJson,
} from '../../src/stocks/morningStore.js';
import { zonedTimeToUtc, zonedDate, zonedClock, addDays } from '../../src/stocks/sessionTimes.js';

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'stocks-store-'));

test('a test process gets no default data folder', () => {
  const saved = process.env.STOCKS_DATA_DIR;
  try {
    delete process.env.STOCKS_DATA_DIR;
    assert.throws(() => stocksDataDir(), /test process/);
    process.env.STOCKS_DATA_DIR = '/somewhere/else';
    assert.equal(stocksDataDir(), '/somewhere/else');
  } finally {
    if (saved === undefined) delete process.env.STOCKS_DATA_DIR;
    else process.env.STOCKS_DATA_DIR = saved;
  }
});

test('a morning survives the round trip to disk', () => {
  const dir = tempDir();
  const morning = {
    date: '2026-12-22', complete: true, session: { preOpen: 1, open: 2, close: 3 }, candidates: ['RUN'],
    symbols: { RUN: { prevClose: 2, prevDate: '2026-12-21', pre: [[1766394000, 2.4, 2.4, 2.4, 2.4, 60000]] } },
  };
  assert.equal(hasMorning(dir, morning.date), false);
  const file = writeMorning(dir, morning);
  assert.equal(file, path.join(dir, 'mornings', '2026-12-22.json.gz'));
  assert.equal(hasMorning(dir, morning.date), true);
  assert.deepEqual(readMorning(dir, morning.date), morning);
});

test('listMornings returns stored dates in order and nothing else', () => {
  const dir = tempDir();
  assert.deepEqual(listMornings(dir), []);
  for (const date of ['2026-12-23', '2026-11-30', '2026-12-01']) writeMorning(dir, { date, symbols: {} });
  fs.writeFileSync(path.join(dir, 'mornings', '2026-12-24.json.gz.tmp-123'), 'half written');
  fs.writeFileSync(path.join(dir, 'mornings', 'notes.txt'), 'x');
  assert.deepEqual(listMornings(dir), ['2026-11-30', '2026-12-01', '2026-12-23']);
});

test('writeJson and readJson create folders as needed', () => {
  const dir = tempDir();
  writeJson(dir, 'scans/2026-12-28T1342Z.json', { rows: [1, 2] });
  assert.deepEqual(readJson(dir, 'scans/2026-12-28T1342Z.json'), { rows: [1, 2] });
});

test('compactBar keeps time in seconds and the six values in order', () => {
  assert.deepEqual(
    compactBar({ t: '2026-12-22T09:00:00Z', o: 1, h: 2, l: 0.5, c: 1.5, v: 300, n: 4, vw: 1.2 }),
    [Date.UTC(2026, 11, 22, 9) / 1000, 1, 2, 0.5, 1.5, 300],
  );
});

test('New York clock times convert in winter, in summer and on the days the clocks change', () => {
  assert.equal(zonedTimeToUtc('2026-12-22', '09:30'), Date.UTC(2026, 11, 22, 14, 30));
  assert.equal(zonedTimeToUtc('2026-12-22', '0400'), Date.UTC(2026, 11, 22, 9, 0));
  assert.equal(zonedTimeToUtc('2026-10-20', '09:30'), Date.UTC(2026, 9, 20, 13, 30));
  // 2026-03-08: clocks go forward at 02:00. 2026-11-01: back at 02:00.
  assert.equal(zonedTimeToUtc('2026-03-08', '09:30'), Date.UTC(2026, 2, 8, 13, 30));
  assert.equal(zonedTimeToUtc('2026-03-08', '01:00'), Date.UTC(2026, 2, 8, 6, 0));
  assert.equal(zonedTimeToUtc('2026-11-01', '09:30'), Date.UTC(2026, 10, 1, 14, 30));
  assert.equal(zonedTimeToUtc('2026-10-30', '16:00'), Date.UTC(2026, 9, 30, 20, 0));
});

test('an instant reads back as New York date and clock', () => {
  const lateEvening = Date.UTC(2026, 11, 23, 3, 15); // 22:15 the day before in New York
  assert.equal(zonedDate(lateEvening), '2026-12-22');
  assert.equal(zonedClock(lateEvening), '22:15');
  assert.equal(zonedClock(Date.UTC(2026, 11, 22, 5, 0)), '00:00');
  assert.equal(zonedDate(Date.UTC(2026, 11, 22, 5, 0)), '2026-12-22');
});

test('addDays crosses months and years', () => {
  assert.equal(addDays('2026-12-28', -7), '2026-12-21');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
});
