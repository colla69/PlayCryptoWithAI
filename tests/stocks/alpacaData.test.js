/**
 * The Alpaca client against a fake fetch: request splitting, paging, the invalid-symbol
 * restart, rate-limit waits — and that the keys never leave the request headers.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAlpacaData, AlpacaError } from '../../src/stocks/alpacaData.js';

const KEY = 'test-key-id-123';
const SECRET = 'test-secret-456';
const settings = {
  dataUrl: 'https://data.test', tradingUrl: 'https://trading.test',
  historyFeed: 'sip', symbolsPerRequest: 2, pageLimit: 10000, newsPageLimit: 50, maxRetries: 2,
};

const reply = (status, body, headers = {}) => ({
  status,
  headers: { get: (name) => headers[name] ?? null },
  json: async () => body,
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

function setup(handler, extra = {}) {
  const calls = [];
  const sleeps = [];
  const client = createAlpacaData({
    keyId: KEY, secret: SECRET, settings,
    fetchImpl: async (url, init) => {
      calls.push({ url: new URL(url), init });
      return handler(new URL(url), calls.length);
    },
    sleep: async (ms) => { sleeps.push(ms); },
    ...extra,
  });
  return { client, calls, sleeps };
}

const barsOf = (...symbols) => Object.fromEntries(symbols.map((s) => [s, [{ t: '2026-12-22T09:00:00Z', c: 1 }]]));

test('refuses to start without keys', () => {
  assert.throws(() => createAlpacaData({ keyId: '', secret: '', settings }), /APCA_API_KEY_ID/);
});

test('keys travel in headers only, never in the URL or an error', async () => {
  const { client, calls } = setup(() => reply(403, { message: 'subscription does not permit querying recent SIP data' }));
  const err = await client.getBars({ symbols: ['AAPL'], timeframe: '1Min', start: 0 }).catch((e) => e);
  assert.ok(err instanceof AlpacaError);
  assert.equal(err.status, 403);
  assert.match(err.message, /recent SIP data/);
  assert.equal(calls[0].init.headers['APCA-API-KEY-ID'], KEY);
  assert.equal(calls[0].init.headers['APCA-API-SECRET-KEY'], SECRET);
  for (const text of [calls[0].url.href, err.message, err.stack]) {
    assert.ok(!text.includes(KEY) && !text.includes(SECRET));
  }
});

test('splits the symbol list into requests and merges the answers', async () => {
  const { client, calls } = setup((url) => reply(200, { bars: barsOf(...url.searchParams.get('symbols').split(',')) }));
  const { bars, invalid } = await client.getBars({
    symbols: ['A', 'B', 'C', 'D', 'E'], timeframe: '1Min', start: Date.UTC(2026, 11, 22, 9), end: '2026-12-22T14:29:00Z',
  });
  assert.deepEqual(calls.map((c) => c.url.searchParams.get('symbols')), ['A,B', 'C,D', 'E']);
  assert.deepEqual(Object.keys(bars), ['A', 'B', 'C', 'D', 'E']);
  assert.deepEqual(invalid, []);
  const params = calls[0].url.searchParams;
  assert.equal(params.get('start'), '2026-12-22T09:00:00.000Z'); // ms -> ISO
  assert.equal(params.get('end'), '2026-12-22T14:29:00Z');
  assert.equal(params.get('feed'), 'sip');
  assert.equal(params.get('adjustment'), 'raw');
  assert.equal(params.get('sort'), 'asc');
});

test('an omitted end is not sent, so the API serves what the plan allows', async () => {
  const { client, calls } = setup(() => reply(200, { bars: {} }));
  await client.getBars({ symbols: ['A'], timeframe: '1Min', start: 0 });
  assert.equal(calls[0].url.searchParams.has('end'), false);
  assert.equal(calls[0].url.searchParams.has('page_token'), false);
});

test('follows every page', async () => {
  const { client, calls } = setup((url) => {
    const token = url.searchParams.get('page_token');
    if (!token) return reply(200, { bars: { A: [{ t: 1 }, { t: 2 }] }, next_page_token: 'p2' });
    if (token === 'p2') return reply(200, { bars: { A: [{ t: 3 }], B: [{ t: 1 }] }, next_page_token: 'p3' });
    return reply(200, { bars: { B: [{ t: 2 }] }, next_page_token: null });
  });
  const { bars } = await client.getBars({ symbols: ['A', 'B'], timeframe: '1Min', start: 0 });
  assert.equal(calls.length, 3);
  assert.deepEqual(bars, { A: [{ t: 1 }, { t: 2 }, { t: 3 }], B: [{ t: 1 }, { t: 2 }] });
});

test('drops a symbol the API rejects and asks again for the rest', async () => {
  const { client, calls } = setup((url) => {
    const symbols = url.searchParams.get('symbols').split(',');
    if (symbols.includes('H024400')) return reply(400, { message: 'invalid symbol: H024400' });
    return reply(200, { bars: barsOf(...symbols) });
  });
  const { bars, invalid } = await client.getBars({ symbols: ['H024400', 'B', 'C'], timeframe: '1Day', start: '2026-12-01' });
  assert.deepEqual(invalid, ['H024400']);
  assert.deepEqual(Object.keys(bars), ['B', 'C']);
  assert.deepEqual(calls.map((c) => c.url.searchParams.get('symbols')), ['H024400,B', 'B', 'C']);
});

test('any other 400 is an error, not a silent drop', async () => {
  const { client } = setup(() => reply(400, { message: 'invalid symbol: ZZZ' })); // not one we sent
  await assert.rejects(client.getBars({ symbols: ['A'], timeframe: '1Day', start: '2026-12-01' }), /invalid symbol: ZZZ/);
});

test('waits for the rate-limit window on a 429, then continues', async () => {
  const nowMs = 1_800_000_000_000;
  const { client, sleeps } = setup(
    (url, n) => (n === 1
      ? reply(429, 'too many requests', { 'x-ratelimit-reset': String(nowMs / 1000 + 20) })
      : reply(200, { bars: barsOf('A') })),
    { now: () => nowMs },
  );
  const { bars } = await client.getBars({ symbols: ['A'], timeframe: '1Min', start: 0 });
  assert.deepEqual(Object.keys(bars), ['A']);
  assert.deepEqual(sleeps, [20_500]);
  assert.equal(client.stats.retries, 1);
});

test('pauses when the window is used up instead of collecting a 429', async () => {
  const nowMs = 1_800_000_000_000;
  const { client, sleeps } = setup(
    () => reply(200, [], { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(nowMs / 1000 + 3) }),
    { now: () => nowMs },
  );
  await client.getCalendar('2026-12-22', '2026-12-22');
  assert.deepEqual(sleeps, [3500]);
});

test('retries a server error with backoff, then gives up', async () => {
  const { client, calls, sleeps } = setup(() => reply(503, '<html><body>Service Unavailable</body></html>'));
  const err = await client.getAssets('active').catch((e) => e);
  assert.ok(err instanceof AlpacaError);
  assert.equal(err.status, 503);
  assert.match(err.message, /Service Unavailable/);
  assert.equal(calls.length, 3); // first try + maxRetries
  assert.deepEqual(sleeps, [1000, 2000]);
});

test('retries a network failure', async () => {
  const { client, calls } = setup((url, n) => {
    if (n === 1) throw new Error('socket hang up');
    return reply(200, [{ date: '2026-12-22' }]);
  });
  assert.deepEqual(await client.getCalendar('2026-12-22', '2026-12-22'), [{ date: '2026-12-22' }]);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url.origin, 'https://trading.test');
});

test('corporate actions are merged across pages by kind', async () => {
  const { client, calls } = setup((url) => (url.searchParams.get('page_token')
    ? reply(200, { corporate_actions: { reverse_splits: [{ symbol: 'B' }], forward_splits: [{ symbol: 'C' }] } })
    : reply(200, { corporate_actions: { reverse_splits: [{ symbol: 'A' }] }, next_page_token: 'n' })));
  const actions = await client.getCorporateActions({ types: ['reverse_split', 'forward_split'], start: '2026-12-21', end: '2026-12-24' });
  assert.deepEqual(actions, { reverse_splits: [{ symbol: 'A' }, { symbol: 'B' }], forward_splits: [{ symbol: 'C' }] });
  assert.equal(calls[0].url.searchParams.get('types'), 'reverse_split,forward_split');
});

test('news follows every page, oldest first, headlines only', async () => {
  const { client, calls } = setup((url) => (url.searchParams.get('page_token')
    ? reply(200, { news: [{ id: 3 }], next_page_token: null })
    : reply(200, { news: [{ id: 1 }, { id: 2 }], next_page_token: 'n' })));
  const news = await client.getNews({ start: Date.UTC(2026, 11, 22), end: '2026-12-22T23:59:59Z' });
  assert.deepEqual(news.map((item) => item.id), [1, 2, 3]);
  const params = calls[0].url.searchParams;
  assert.equal(calls[0].url.pathname, '/v1beta1/news');
  assert.equal(params.get('start'), '2026-12-22T00:00:00.000Z');
  assert.equal(params.get('sort'), 'asc');
  assert.equal(params.get('limit'), '50');
  assert.equal(params.get('include_content'), 'false');
  assert.equal(params.has('symbols'), false); // no filter = every headline
  assert.equal(calls[1].url.searchParams.get('page_token'), 'n');
});
