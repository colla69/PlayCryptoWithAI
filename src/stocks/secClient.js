/**
 * Requests to the SEC's EDGAR — the one place that paces them and names the contact.
 *
 * EDGAR is open to automated reading under its fair-access rule: at most 10 requests a second
 * and a User-Agent that names a contact. The contact comes from SEC_CONTACT_EMAIL in .env and
 * travels in that header only — never in a URL, a log line or an error message.
 *
 * A refusal (HTTP 403, the SEC's answer to a reader it has blocked) throws and is not retried
 * or worked around.
 */
import config from '../../config/stocks.js';

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @param {object} [deps]
 * @param {string} [deps.contact]
 * @param {typeof fetch} [deps.fetchImpl] injected in tests
 * @param {(ms:number)=>Promise<void>} [deps.sleep] injected in tests
 * @param {()=>number} [deps.now]
 * @param {object} [deps.settings] config.sec
 */
export function createSecClient({
  contact = process.env.SEC_CONTACT_EMAIL,
  fetchImpl = globalThis.fetch,
  sleep = defaultSleep,
  now = Date.now,
  settings = config.sec,
} = {}) {
  if (!contact) throw new Error('SEC_CONTACT_EMAIL is not set in .env: the SEC asks automated readers to name a contact');
  const headers = { 'User-Agent': `${settings.clientName} ${contact}`, Accept: 'application/json' };
  // One request leaves every 1/requestsPerSecond seconds, whichever caller sends it.
  const gapMs = 1000 / settings.requestsPerSecond;
  const stats = { requests: 0 };
  let nextAt = 0;

  /** @returns {Promise<object|null>} the parsed body; null when the SEC has no such record (404) */
  async function getJson(url) {
    for (let attempt = 0; ; attempt++) {
      const at = Math.max(now(), nextAt);
      nextAt = at + gapMs;
      await sleep(at - now());
      stats.requests++;
      let res;
      try {
        res = await fetchImpl(url, { headers });
      } catch (err) {
        if (attempt >= settings.maxRetries) throw new Error(`${url}: ${err.message} — stopped after ${attempt + 1} tries`);
        await sleep(settings.retryMs * (attempt + 1));
        continue;
      }
      if (res.status === 404) return null;
      if (res.status === 403) throw new Error(`${url}: HTTP 403 — the SEC refused the request, stopped`);
      if (res.status === 429 || res.status >= 500) {
        if (attempt >= settings.maxRetries) throw new Error(`${url}: HTTP ${res.status} — stopped after ${attempt + 1} tries`);
        await sleep(settings.retryMs * (attempt + 1));
        continue;
      }
      if (!res.ok) throw new Error(`${url}: HTTP ${res.status} — stopped`);
      return res.json();
    }
  }

  return { getJson, stats };
}
