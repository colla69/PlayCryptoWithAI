/**
 * Headline timing against a scan listing, and the headline store: each timing class, the
 * minutes won back, and that a missing day is an error instead of "no news".
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { headlineTimes, headlineTiming, hintList } from '../../src/stocks/newsLeadStudy.js';
import { compactNews, writeNewsDay, readNewsRange, hasCompleteNewsDay } from '../../src/stocks/newsStore.js';

const MIN = 60_000;
const at = (clock) => Date.parse(`2026-12-22T${clock}:00Z`);
// Pre-market opens 09:00 UTC, the stock is listed live at 12:00 and by the late feed at 12:15.
const window = { sinceMs: Date.parse('2026-12-21T21:00:00Z'), preOpenMs: at('09:00'), untilMs: at('21:00') };
const detection = { liveAt: at('12:00'), lateAt: at('12:15') };

test('a headline before the pre-market opens is overnight', () => {
  const timing = headlineTiming([Date.parse('2026-12-21T22:30:00Z')], detection, window);
  assert.equal(timing.kind, 'overnight');
  assert.equal(timing.leadMinutes, 13.5 * 60);
  assert.equal(timing.gainMinutes, 15); // listed when the price qualifies: the whole delay
});

test('a pre-market headline ahead of the listing reports its lead', () => {
  const timing = headlineTiming([at('11:40')], detection, window);
  assert.equal(timing.kind, 'before');
  assert.equal(timing.leadMinutes, 20);
  assert.equal(timing.gainMinutes, 15);
});

test('a headline between the live and the late listing wins back only what is left', () => {
  const timing = headlineTiming([at('12:05')], detection, window);
  assert.equal(timing.kind, 'between');
  assert.equal(timing.gainMinutes, 10);
  assert.equal(timing.leadMinutes, undefined);
});

test('a headline at or after the late listing wins nothing', () => {
  assert.deepEqual(headlineTiming([at('12:15')], detection, window), { headlineAt: at('12:15'), kind: 'after', gainMinutes: 0 });
});

test('headlines outside the window do not count', () => {
  const old = Date.parse('2026-12-21T20:59:00Z'); // before the previous close
  assert.equal(headlineTiming([old, at('21:00')], detection, window).kind, 'none');
  assert.equal(headlineTiming(undefined, detection, window).kind, 'none');
  // The first one inside the window is used, not the first one overall.
  assert.equal(headlineTiming([old, at('11:59')], detection, window).leadMinutes, 1);
});

test('headlineTimes groups by every tagged symbol; hintList respects the cut-off', () => {
  const times = headlineTimes([
    { t: at('08:00'), symbols: ['A', 'B'] },
    { t: at('10:00'), symbols: ['A'] },
    { t: at('13:00'), symbols: ['C'] },
    { t: at('13:30'), symbols: [] },
  ]);
  assert.deepEqual(times.get('A'), [at('08:00'), at('10:00')]);
  assert.deepEqual([...hintList(times, window.sinceMs, at('12:00'))].sort(), ['A', 'B']);
  assert.deepEqual([...hintList(times, window.sinceMs, at('14:00'), (symbol) => symbol !== 'A')].sort(), ['B', 'C']);
  assert.equal(hintList(times, at('09:00'), at('09:30')).size, 0);
});

test('the store reads a range across days, each id once, and refuses a missing day', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stocks-news-'));
  const item = (id, iso, symbols = ['A']) => compactNews({
    id, created_at: iso, updated_at: iso, symbols, headline: `h${id}`, source: 's', url: 'u', summary: 'dropped',
  });
  const afterBoth = Date.parse('2026-12-23T00:00:00Z');
  writeNewsDay(dir, '2026-12-21', [item(1, '2026-12-21T20:00:00Z'), item(2, '2026-12-21T23:59:59Z')], afterBoth);
  writeNewsDay(dir, '2026-12-22', [item(2, '2026-12-21T23:59:59Z'), item(3, '2026-12-22T10:00:00Z')], Date.parse('2026-12-22T12:00:00Z'));

  assert.equal(hasCompleteNewsDay(dir, '2026-12-21'), true);
  assert.equal(hasCompleteNewsDay(dir, '2026-12-22'), false); // fetched before the day ended
  assert.equal(hasCompleteNewsDay(dir, '2026-12-23'), false);

  const range = readNewsRange(dir, Date.parse('2026-12-21T21:00:00Z'), Date.parse('2026-12-22T14:30:00Z'));
  assert.deepEqual(range.map((n) => n.id), [2, 3]);
  assert.equal(range[0].summary, undefined);
  assert.equal(range[1].t, Date.parse('2026-12-22T10:00:00Z'));
  assert.throws(() => readNewsRange(dir, Date.parse('2026-12-22T10:00:00Z'), Date.parse('2026-12-23T10:00:00Z')), /2026-12-23 is not stored/);
  fs.rmSync(dir, { recursive: true, force: true });
});
