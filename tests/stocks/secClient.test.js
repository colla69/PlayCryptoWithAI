/**
 * The SEC client: it names the contact in the header only, takes "no such record" as an
 * answer, retries what may pass, and stops at a refusal instead of trying again.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSecClient } from '../../src/stocks/secClient.js';

const settings = { clientName: 'quote-check/0.1', requestsPerSecond: 1000, maxRetries: 2, retryMs: 1 };
const contact = 'contact@example.test';
const answer = (status, body = {}) => ({ status, ok: status >= 200 && status < 300, json: async () => body });

function clientWith(answers) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    const next = answers.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  return { calls, client: createSecClient({ contact, settings, fetchImpl, sleep: async () => {} }) };
}

test('the contact travels in the User-Agent and nowhere else', async () => {
  const { calls, client } = clientWith([answer(200, { ok: 1 })]);
  assert.deepEqual(await client.getJson('https://data.sec.gov/x.json'), { ok: 1 });
  assert.equal(calls[0].options.headers['User-Agent'], `quote-check/0.1 ${contact}`);
  assert.equal(calls[0].url.includes(contact), false);
});

test('without a contact no client is made', () => {
  assert.throws(() => createSecClient({ contact: '', settings }), /SEC_CONTACT_EMAIL/);
});

test('a record the SEC does not have is null, not an error', async () => {
  const { calls, client } = clientWith([answer(404)]);
  assert.equal(await client.getJson('https://data.sec.gov/none.json'), null);
  assert.equal(calls.length, 1);
});

test('a refusal stops at once and is not asked again', async () => {
  const { calls, client } = clientWith([answer(403), answer(200)]);
  await assert.rejects(client.getJson('https://data.sec.gov/x.json'), /403/);
  assert.equal(calls.length, 1);
});

test('a busy answer or a network error is asked again, up to the limit', async () => {
  const { calls, client } = clientWith([answer(429), new Error('socket hang up'), answer(200, { ok: 2 })]);
  assert.deepEqual(await client.getJson('https://data.sec.gov/x.json'), { ok: 2 });
  assert.equal(calls.length, 3);
  assert.equal(client.stats.requests, 3);

  const failing = clientWith([answer(503), answer(503), answer(503), answer(200)]);
  await assert.rejects(failing.client.getJson('https://data.sec.gov/x.json'), /503 — stopped after 3 tries/);
  assert.equal(failing.calls.length, 3);
});

test('an error message never holds the contact', async () => {
  const { client } = clientWith([answer(403)]);
  await assert.rejects(client.getJson('https://data.sec.gov/x.json'), (err) => !err.message.includes(contact));
});
