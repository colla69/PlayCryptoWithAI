/**
 * Building a morning from a fake Alpaca client: what is requested, what is kept, and that
 * today's unfinished morning stops at what the feed has — the same function serves the
 * replay and the live look.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import config from '../../config/stocks.js';
import {
  buildUniverse, sessionOf, loadPrevCloses, splitRatiosFor, buildMorning,
} from '../../src/stocks/morningBuilder.js';

const MINUTE = 60_000;
const DATE = '2026-12-22';
const calendarDay = { date: DATE, open: '09:30', close: '16:00', session_open: '0400' };
const PRE_OPEN = Date.UTC(2026, 11, 22, 9, 0);
const OPEN = Date.UTC(2026, 11, 22, 14, 30);
const CLOSE = Date.UTC(2026, 11, 22, 21, 0);
const NEXT_DAY = CLOSE + 12 * 60 * MINUTE;

const minuteBar = (ms, close, volume) => ({ t: new Date(ms).toISOString(), o: close, h: close, l: close, c: close, v: volume });
const dayBar = (date, close) => ({ t: `${date}T05:00:00Z`, o: close, h: close, l: close, c: close, v: 1000 });

/** Serves bars like the API: by timeframe and feed, from `start`, to `end` inclusive when given. */
function fakeClient(data) {
  const calls = [];
  return {
    calls,
    async getBars(q) {
      calls.push(q);
      const table = data[`${q.timeframe}:${q.feed ?? 'sip'}`] ?? {};
      const start = typeof q.start === 'number' ? q.start : Date.parse(q.start);
      const end = q.end === undefined ? Infinity : (typeof q.end === 'number' ? q.end : Date.parse(`${q.end}T23:59:59Z`));
      const bars = {};
      for (const symbol of q.symbols) {
        const list = (table[symbol] ?? []).filter((bar) => Date.parse(bar.t) >= start && Date.parse(bar.t) <= end);
        if (list.length) bars[symbol] = list;
      }
      return { bars, invalid: [] };
    },
  };
}

const market = () => ({
  '1Day:sip': {
    RUN: [dayBar('2026-12-18', 1.8), dayBar('2026-12-21', 2)],
    FLAT: [dayBar('2026-12-21', 10)],
    THIN: [dayBar('2026-12-17', 4)], // last traded three sessions ago
    SPLT: [dayBar('2026-12-21', 0.3)],
    TODAY: [dayBar('2026-12-22', 9)], // only today's bar: no previous close
  },
  '1Min:sip': {
    RUN: [
      minuteBar(PRE_OPEN + 60 * MINUTE, 2.4, 60000),
      minuteBar(OPEN - MINUTE, 2.5, 5000),
      minuteBar(OPEN, 2.6, 9000),
      minuteBar(CLOSE - MINUTE, 2.2, 9000),
      minuteBar(CLOSE, 2.1, 100), // after-hours
    ],
    FLAT: [minuteBar(PRE_OPEN + 10 * MINUTE, 10.1, 90000), minuteBar(OPEN + MINUTE, 10.2, 500)],
    THIN: [minuteBar(PRE_OPEN + 20 * MINUTE, 5, 500)], // +25% on too little volume
    SPLT: [minuteBar(PRE_OPEN + 30 * MINUTE, 2.9, 40000)],
    TODAY: [minuteBar(PRE_OPEN + 5 * MINUTE, 9, 99999)],
  },
  '1Min:iex': {
    RUN: [minuteBar(PRE_OPEN + 61 * MINUTE, 2.41, 300), minuteBar(OPEN + 2 * MINUTE, 2.6, 100), minuteBar(CLOSE, 2.1, 1)],
    FLAT: [minuteBar(PRE_OPEN + 10 * MINUTE, 10.1, 10)],
  },
});
const universe = ['FLAT', 'NONE', 'RUN', 'SPLT', 'THIN', 'TODAY'];

test('buildUniverse keeps delisted symbols and drops OTC and placeholder ids', () => {
  const active = [
    { symbol: 'AAPL', exchange: 'NASDAQ' }, { symbol: 'BRK.B', exchange: 'NYSE' }, { symbol: 'OTCX', exchange: 'OTC' },
  ];
  const inactive = [
    { symbol: 'GONE', exchange: 'NYSE' }, { symbol: 'H024400', exchange: 'NASDAQ' },
    { symbol: 'M53RGT011', exchange: 'NYSE' }, { symbol: 'AAPL', exchange: 'NASDAQ' },
  ];
  assert.deepEqual(buildUniverse(active, inactive), ['AAPL', 'BRK.B', 'GONE']);
});

test('sessionOf reads winter and summer time and a half day', () => {
  assert.deepEqual(sessionOf(calendarDay), { preOpen: PRE_OPEN, open: OPEN, close: CLOSE });
  const halfDay = sessionOf({ date: '2026-12-24', open: '09:30', close: '13:00', session_open: '0400' });
  assert.equal(halfDay.close, Date.UTC(2026, 11, 24, 18, 0));
  const summer = sessionOf({ date: '2026-07-01', open: '09:30', close: '16:00', session_open: '0400' });
  assert.equal(summer.open, Date.UTC(2026, 6, 1, 13, 30));
});

test('splitRatiosFor gives old shares per new share for splits effective that day', () => {
  const actions = {
    reverse_splits: [
      { symbol: 'APVO', ex_date: DATE, old_rate: 9, new_rate: 1 },
      { symbol: 'LATER', ex_date: '2026-12-23', old_rate: 10, new_rate: 1 },
    ],
    forward_splits: [{ symbol: 'BIG', ex_date: DATE, old_rate: 1, new_rate: 10 }],
  };
  assert.deepEqual(splitRatiosFor(actions, DATE), { APVO: 9, BIG: 0.1 });
  assert.deepEqual(splitRatiosFor({}, DATE), {});
});

test('the previous close is the latest daily bar before the date, never the day itself', async () => {
  const client = fakeClient(market());
  const prev = await loadPrevCloses({ client, symbols: universe, date: DATE });
  assert.deepEqual(prev.RUN, { close: 2, date: '2026-12-21' });
  assert.deepEqual(prev.THIN, { close: 4, date: '2026-12-17' });
  assert.equal(prev.TODAY, undefined);
  assert.equal(client.calls[0].adjustment, 'raw');
  assert.equal(client.calls[0].end, '2026-12-21');
});

test('a finished day: pre-market for everyone, the rest only for candidates', async () => {
  const client = fakeClient(market());
  const morning = await buildMorning({
    client, calendarDay, universe, splitRatios: { SPLT: 10 }, nowMs: NEXT_DAY,
  });

  assert.equal(morning.complete, true);
  assert.deepEqual(morning.session, { preOpen: PRE_OPEN, open: OPEN, close: CLOSE });
  assert.deepEqual(Object.keys(morning.symbols).sort(), ['FLAT', 'RUN', 'SPLT', 'THIN']);
  assert.deepEqual(morning.candidates, ['RUN']);
  assert.deepEqual(morning.candidateFloor, config.download.candidateFloor);

  // Minute bars are asked only for stocks with a previous close.
  const preCall = client.calls[1];
  assert.deepEqual(preCall.symbols, ['FLAT', 'RUN', 'SPLT', 'THIN']);
  assert.equal(preCall.start, PRE_OPEN);

  const run = morning.symbols.RUN;
  assert.equal(run.prevClose, 2);
  assert.equal(run.prevDate, '2026-12-21');
  assert.deepEqual(run.pre.map((bar) => bar[0] * 1000), [PRE_OPEN + 60 * MINUTE, OPEN - MINUTE]);
  assert.deepEqual(run.day.map((bar) => bar[0] * 1000), [OPEN, CLOSE - MINUTE]); // no after-hours bar
  assert.deepEqual(run.iex.map((bar) => bar[0] * 1000), [PRE_OPEN + 61 * MINUTE, OPEN + 2 * MINUTE]);
  assert.deepEqual(run.pre[0], [(PRE_OPEN + 60 * MINUTE) / 1000, 2.4, 2.4, 2.4, 2.4, 60000]);

  // Not candidates: +1% on volume, +25% on 500 shares, and a split that is not a gap.
  for (const symbol of ['FLAT', 'THIN', 'SPLT']) {
    assert.equal(morning.symbols[symbol].day, undefined, symbol);
    assert.equal(morning.symbols[symbol].iex, undefined, symbol);
  }
  assert.equal(morning.symbols.SPLT.splitRatio, 10);
  assert.equal(morning.symbols.RUN.splitRatio, undefined);
});

test('pre-market is cut at the open even when the feed returns more', async () => {
  const client = fakeClient(market());
  const original = client.getBars;
  client.getBars = (q) => original({ ...q, end: q.timeframe === '1Min' ? undefined : q.end });
  const morning = await buildMorning({ client, calendarDay, universe, nowMs: NEXT_DAY });
  assert.ok(morning.symbols.RUN.pre.every((bar) => bar[0] * 1000 < OPEN));
  assert.ok(morning.symbols.FLAT.pre.every((bar) => bar[0] * 1000 < OPEN));
  assert.ok(morning.symbols.RUN.day.every((bar) => bar[0] * 1000 >= OPEN && bar[0] * 1000 < CLOSE));
});

test('today before the open: no end on the delayed feed, no regular-session request', async () => {
  const client = fakeClient(market());
  const nowMs = OPEN - 48 * MINUTE;
  const morning = await buildMorning({ client, calendarDay, universe, splitRatios: { SPLT: 10 }, nowMs });

  assert.equal(morning.complete, false);
  const minuteCalls = client.calls.filter((q) => q.timeframe === '1Min');
  assert.equal(minuteCalls.length, 2);
  assert.equal(minuteCalls[0].end, undefined); // the API serves up to now - 15 min
  assert.equal(minuteCalls[1].feed, 'iex');
  assert.equal(minuteCalls[1].end, nowMs);
  assert.deepEqual(morning.candidates, ['RUN']);
  assert.equal(morning.symbols.RUN.day, undefined);
});

test('nothing is asked of the delayed feed before it can have today\'s first bar', async () => {
  const client = fakeClient(market());
  const morning = await buildMorning({ client, calendarDay, universe, nowMs: PRE_OPEN + 5 * MINUTE });
  assert.deepEqual(morning.symbols, {});
  assert.deepEqual(morning.candidates, []);
  assert.equal(client.calls.filter((q) => q.timeframe === '1Min').length, 0);
});
