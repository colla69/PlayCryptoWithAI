#!/usr/bin/env node
/**
 * Event study of trendline breaks: step 1 of docs/plans/2026-12-trendline-breaks.md.
 *
 * Finds every first break of a falling line on price (P), on RSI (R), and P with an RSI break
 * in the bars before it (P+R), and measures the return after it against two controls:
 *   - other coins at the same moment with the same recent move (is it only momentum, or the
 *     market?). Bars of the same coin around the event are not used: on a random walk they
 *     showed a return of −0.1% to −0.4% where 0 is true, because a line exists only when
 *     price fell before the break, and picking earlier bars depends on what came later.
 *   - the flat break at the same second pivot, H (does the slope add anything?)
 *
 * Every rule and number below is fixed in the plan. Changing one is a new trial.
 * Reads the candle folder, writes only --out.
 *
 *   PAPER_MODE=true node src/scripts/runTrendlineEventStudy.mjs \
 *     --dir data/candles_deep_2026-08-10 --tf 12h --out /tmp/trendline_deep_12h.json
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import config from '../../config/default.js';
import { SLIPPAGE_TIERS } from '../backtester/baselineFramework.js';
import { calculateRSI, computeATRPct } from '../utils/indicators.js';
import { lineBreaks } from '../utils/trendlines.js';

// ── Pre-registered rules ────────────────────────────────────────────────────
const SWING_WINDOW = 5;        // bars on each side of a pivot
const MAX_LINE_AGE = 60;       // the first anchor is at most this many bars back
const ATR_PERIOD = 14;
const ATR_MARGIN = 0.5;        // price break: close above the line by 0.5 ATR
const RSI_PERIOD = 14;
const RSI_MARGIN = 2;          // RSI break: 2 points above its line
const LEAD_BARS = 6;           // P+R: an RSI break on the same bar or up to 6 bars before
const HORIZONS = [1, 3, 6, 12];
const PRIMARY_HORIZON = 6;
const CONTROL_GAP = 6;         // a coin whose own line broke in the last 6 bars is not a control
const MOMENTUM_BARS = 3;       // matched on the 3-bar move in ATR units
const MATCH_BAND = 0.5;
const MIN_MATCHES = 3;
const SPLIT_TS = Date.UTC(2024, 4, 1); // both halves must agree
const FEE_PCT = 0.001;
const FAMILY_TESTS = 6;        // 3 variants × 2 timeframes
const ALPHA_EDGE = 0.05 / FAMILY_TESTS;
const ALPHA_SLOPE = 0.05;
const BOOTSTRAP_RUNS = 5000;
const SEED = 20261219;
const WEEK_MS = 7 * 86_400_000;
const MIN_BARS = 300;

const argv = process.argv.slice(2);
const arg = (name, fallback = null) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : fallback);
const dir = arg('dir', 'data/candles');
const tf = arg('tf', '12h');
const out = arg('out');
const TF_MS = { '12h': 12 * 3_600_000, '4h': 4 * 3_600_000 }[tf];
if (!out || !TF_MS) {
  console.error('usage: --out <file> [--dir data/candles] [--tf 12h|4h]');
  process.exit(1);
}

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const pct = (x, digits = 2) => (Number.isFinite(x) ? `${(x * 100).toFixed(digits)}%` : 'n/a');
const tierOf = (slip) => (slip <= 0.001 ? 'large' : slip <= 0.002 ? 'mid' : 'micro');

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ── Events of one symbol ────────────────────────────────────────────────────
function studySymbol(symbol, candles) {
  const n = candles.length;
  const open = candles.map((c) => Number(c.open));
  const close = candles.map((c) => Number(c.close));
  const logClose = close.map(Math.log);
  const logHigh = candles.map((c) => Math.log(Number(c.high)));
  const logLow = candles.map((c) => Math.log(Number(c.low)));
  // The bot's ATR(14), as of each bar.
  const atrPct = candles.map((_, t) => computeATRPct(candles.slice(Math.max(0, t - ATR_PERIOD - 1), t + 1), ATR_PERIOD) ?? NaN);
  const rsiTail = calculateRSI(close, RSI_PERIOD);
  const rsi = new Array(n - rsiTail.length).fill(NaN).concat(rsiTail);
  const priceMargin = atrPct.map((a) => ATR_MARGIN * a);
  const momentum = logClose.map((v, t) => (t >= MOMENTUM_BARS ? (v - logClose[t - MOMENTUM_BARS]) / atrPct[t] : NaN));

  const rule = { k: SWING_WINDOW, maxAge: MAX_LINE_AGE };
  const negate = (xs) => xs.map((x) => -x);
  const rsiMirror = rsi.map((x) => 100 - x);
  const found = {
    P: lineBreaks({ pivotValues: logHigh, closeValues: logClose, margin: priceMargin, ...rule }),
    H: lineBreaks({ pivotValues: logHigh, closeValues: logClose, margin: priceMargin, ...rule, flat: true }),
    R: lineBreaks({ pivotValues: rsi, closeValues: rsi, margin: RSI_MARGIN, ...rule }),
    P_SELL: lineBreaks({ pivotValues: negate(logLow), closeValues: negate(logClose), margin: priceMargin, ...rule }),
    R_SELL: lineBreaks({ pivotValues: rsiMirror, closeValues: rsiMirror, margin: RSI_MARGIN, ...rule }),
  };
  const rsiBreakBars = found.R.map((e) => e.t);
  const hasRsiLead = (e) => rsiBreakBars.some((s) => s <= e.t && s >= e.t - LEAD_BARS);
  found.PR = found.P.filter(hasRsiLead);
  found.P_NO_R = found.P.filter((e) => !hasRsiLead(e));

  const slip = SLIPPAGE_TIERS[symbol];
  if (slip == null) throw new Error(`no slippage tier for ${symbol}`);
  const index = new Map(candles.map((c, i) => [c.timestamp, i]));

  return {
    symbol,
    found,
    momentum,
    cost: 2 * (FEE_PCT + slip),
    tier: tierOf(slip),
    timeOf: (t) => candles[t].timestamp,
    eventBars: Object.fromEntries(Object.entries(found).map(([v, events]) => [v, new Set(events.map((e) => e.t))])),
    barAt: (ts) => index.get(ts),
    /**
     * Return h bars after the decision made on the bar that opened at `ts`: live buys at the
     * open of the next bar. Looked up by time, never by array offset, so a gap in one coin
     * cannot shift its clock against the others. NaN when a bar is missing.
     */
    forward(ts, h) {
      const entry = index.get(ts + TF_MS);
      const exit = index.get(ts + h * TF_MS);
      return entry == null || exit == null ? NaN : close[exit] / open[entry] - 1;
    },
  };
}

/** Each event with its controls: the other coins at the same moment. */
function buildRecords(books) {
  const records = [];
  let dropped = 0;
  for (const book of books) {
    for (const [variant, events] of Object.entries(book.found)) {
      for (const e of events) {
        const ts = book.timeOf(e.t);
        const fwd = Object.fromEntries(HORIZONS.map((h) => [h, book.forward(ts, h)]));
        const own = book.momentum[e.t];
        if (!Number.isFinite(own) || HORIZONS.some((h) => !Number.isFinite(fwd[h]))) { dropped++; continue; }

        // P+R and its complement are both price breaks: a coin with any price break is treated.
        const treated = variant === 'PR' || variant === 'P_NO_R' ? 'P' : variant;
        const all = Object.fromEntries(HORIZONS.map((h) => [h, []]));
        const matched = Object.fromEntries(HORIZONS.map((h) => [h, []]));
        for (const other of books) {
          if (other === book) continue;
          const u = other.barAt(ts);
          if (u == null || !Number.isFinite(other.momentum[u])) continue;
          let brokeLately = false;
          for (let j = u - CONTROL_GAP; j <= u && !brokeLately; j++) brokeLately = other.eventBars[treated].has(j);
          if (brokeLately) continue;
          const r = Object.fromEntries(HORIZONS.map((h) => [h, other.forward(ts, h)]));
          if (HORIZONS.some((h) => !Number.isFinite(r[h]))) continue;
          const isMatch = Math.abs(other.momentum[u] - own) <= MATCH_BAND;
          for (const h of HORIZONS) {
            all[h].push(r[h]);
            if (isMatch) matched[h].push(r[h]);
          }
        }
        records.push({
          variant,
          symbol: book.symbol,
          ts,
          week: Math.floor(ts / WEEK_MS),
          cost: book.cost,
          tier: book.tier,
          fwd,
          random: all[PRIMARY_HORIZON].length ? Object.fromEntries(HORIZONS.map((h) => [h, mean(all[h])])) : null,
          matched: matched[PRIMARY_HORIZON].length >= MIN_MATCHES
            ? Object.fromEntries(HORIZONS.map((h) => [h, mean(matched[h])])) : null,
        });
      }
    }
  }
  return { records, dropped };
}

// ── Statistics: weeks are resampled, because breaks cluster on the same dates ──
function byWeek(rows, valueOf) {
  const weeks = new Map();
  for (const r of rows) {
    const w = weeks.get(r.week) ?? { sum: 0, n: 0 };
    w.sum += valueOf(r);
    w.n += 1;
    weeks.set(r.week, w);
  }
  return weeks;
}

/** Bootstrap of mean(A) − mean(B) over weeks; with no B it is the mean of A. */
function bootstrap(rowsA, valueA, rowsB = null, valueB = null) {
  const a = byWeek(rowsA, valueA);
  const b = rowsB ? byWeek(rowsB, valueB) : new Map();
  const weeks = [...new Set([...a.keys(), ...b.keys()])];
  const stat = (pick) => {
    let sa = 0, na = 0, sb = 0, nb = 0;
    for (const w of pick) {
      const x = a.get(w);
      const y = b.get(w);
      if (x) { sa += x.sum; na += x.n; }
      if (y) { sb += y.sum; nb += y.n; }
    }
    if (!na || (rowsB && !nb)) return NaN;
    return sa / na - (rowsB ? sb / nb : 0);
  };
  const point = stat(weeks);
  const rnd = mulberry32(SEED);
  const draws = [];
  for (let i = 0; i < BOOTSTRAP_RUNS; i++) {
    const pick = weeks.map(() => weeks[Math.floor(rnd() * weeks.length)]);
    const s = stat(pick);
    if (Number.isFinite(s)) draws.push(s);
  }
  draws.sort((x, y) => x - y);
  const q = (p) => draws[Math.min(draws.length - 1, Math.max(0, Math.floor(p * draws.length)))];
  return {
    point,
    lo: q(0.025),
    hi: q(0.975),
    pOneSided: (draws.filter((d) => d <= 0).length + 1) / (draws.length + 1),
    weeks: weeks.length,
  };
}

function describe(rows, h) {
  const withMatch = rows.filter((r) => r.matched);
  const netExcess = (r) => r.fwd[h] - r.cost - r.matched[h];
  const half = (isEarly) => {
    const part = withMatch.filter((r) => (r.ts < SPLIT_TS) === isEarly);
    return { n: part.length, netExcess: mean(part.map(netExcess)) };
  };
  return {
    events: rows.length,
    matchedEvents: withMatch.length,
    symbols: new Set(rows.map((r) => r.symbol)).size,
    meanForward: mean(rows.map((r) => r.fwd[h])),
    meanForwardNet: mean(rows.map((r) => r.fwd[h] - r.cost)),
    winRateNet: mean(rows.map((r) => (r.fwd[h] - r.cost > 0 ? 1 : 0))),
    meanRandomControl: mean(rows.filter((r) => r.random).map((r) => r.random[h])),
    meanMatchedControl: mean(withMatch.map((r) => r.matched[h])),
    grossExcessVsMatched: mean(withMatch.map((r) => r.fwd[h] - r.matched[h])),
    netExcessVsMatched: withMatch.length ? bootstrap(withMatch, netExcess) : null,
    before: half(true),
    after: half(false),
  };
}

// ── Run ─────────────────────────────────────────────────────────────────────
const hash = crypto.createHash('sha256');
const books = [];
const skipped = [];
for (const symbol of config.symbols) {
  const name = `${symbol.replace('/', '_')}_${tf}.json`;
  const file = path.join(dir, name);
  if (!fs.existsSync(file)) { skipped.push(`${symbol} (no file)`); continue; }
  const text = fs.readFileSync(file, 'utf8');
  hash.update(name).update(text);
  const raw = JSON.parse(text);
  const candles = (Array.isArray(raw) ? raw : raw.candles ?? []).slice(0, -1); // the last bar may still be forming
  if (candles.length < MIN_BARS) { skipped.push(`${symbol} (${candles.length} bars)`); continue; }
  books.push(studySymbol(symbol, candles));
}
const { records, dropped } = buildRecords(books);

const VARIANTS = ['P', 'R', 'PR', 'H', 'P_NO_R', 'P_SELL', 'R_SELL'];
const rowsOf = Object.fromEntries(VARIANTS.map((v) => [v, records.filter((r) => r.variant === v)]));
const stats = Object.fromEntries(VARIANTS.map((v) => [v, Object.fromEntries(HORIZONS.map((h) => [h, describe(rowsOf[v], h)]))]));

const h = PRIMARY_HORIZON;
const grossExcess = (r) => r.fwd[h] - r.matched[h];
const matchedRows = (v) => rowsOf[v].filter((r) => r.matched);
const slopeTests = Object.fromEntries(['P', 'R', 'PR'].map((v) => [v, bootstrap(matchedRows(v), grossExcess, matchedRows('H'), grossExcess)]));
const leadTest = bootstrap(matchedRows('PR'), grossExcess, matchedRows('P_NO_R'), grossExcess);

const verdicts = Object.fromEntries(['P', 'R', 'PR'].map((v) => {
  const s = stats[v][h];
  const edge = s.netExcessVsMatched;
  const gateEdge = Boolean(edge) && edge.point > 0 && edge.pOneSided < ALPHA_EDGE
    && s.before.netExcess > 0 && s.after.netExcess > 0 && s.meanForwardNet > 0;
  const slope = slopeTests[v];
  const gateSlope = slope.point > 0 && slope.pOneSided < ALPHA_SLOPE;
  return [v, { gateEdge, gateSlope, pass: gateEdge && gateSlope }];
}));

const tiers = Object.fromEntries(['large', 'mid', 'micro'].map((t) => {
  const rows = matchedRows('P').filter((r) => r.tier === t);
  return [t, { events: rows.length, netExcessVsMatched: mean(rows.map((r) => r.fwd[h] - r.cost - r.matched[h])) }];
}));

const result = {
  generatedAt: new Date().toISOString(),
  dir,
  timeframe: tf,
  fingerprint: hash.digest('hex').slice(0, 12),
  symbols: books.length,
  skipped,
  eventsDroppedForGaps: dropped,
  rules: {
    SWING_WINDOW, MAX_LINE_AGE, ATR_PERIOD, ATR_MARGIN, RSI_PERIOD, RSI_MARGIN, LEAD_BARS, HORIZONS,
    PRIMARY_HORIZON, CONTROL_GAP, MOMENTUM_BARS, MATCH_BAND, MIN_MATCHES,
    SPLIT: new Date(SPLIT_TS).toISOString().slice(0, 10), FEE_PCT, ALPHA_EDGE, ALPHA_SLOPE, BOOTSTRAP_RUNS, SEED,
  },
  stats,
  slopeTests,
  leadTest,
  verdicts,
  descriptive: { priceBreakByTier: tiers },
};
fs.writeFileSync(out, JSON.stringify(result, null, 2));

// ── Report ──────────────────────────────────────────────────────────────────
console.log(`\nTrendline event study: ${dir}, ${tf}, ${result.symbols} symbols, files ${result.fingerprint}`);
if (skipped.length) console.log(`skipped: ${skipped.join(', ')}`);
if (dropped) console.log(`events dropped for missing bars: ${dropped}`);
console.log(`\nReturn ${h} bars after the break, bought at the next open. Net = after fees and slippage.`);
console.log('variant  events matched  fwd net   win   others  matched  net excess [95% CI]            p      before   after');
for (const v of VARIANTS) {
  const s = stats[v][h];
  const e = s.netExcessVsMatched;
  console.log([
    v.padEnd(8), String(s.events).padStart(6), String(s.matchedEvents).padStart(7),
    pct(s.meanForwardNet).padStart(8), pct(s.winRateNet, 0).padStart(5), pct(s.meanRandomControl).padStart(8),
    pct(s.meanMatchedControl).padStart(8),
    (e ? `${pct(e.point)} [${pct(e.lo)}, ${pct(e.hi)}]` : 'n/a').padStart(30),
    (e ? e.pOneSided.toFixed(4) : 'n/a').padStart(7),
    `${pct(s.before.netExcess)} (${s.before.n})`.padStart(14), `${pct(s.after.netExcess)} (${s.after.n})`.padStart(14),
  ].join(' '));
}
console.log('\nOther horizons, net excess over matched coins:');
for (const v of ['P', 'R', 'PR', 'H']) {
  console.log(`  ${v.padEnd(4)} ${HORIZONS.map((x) => `${x} bars ${pct(stats[v][x].netExcessVsMatched?.point)}`).join('   ')}`);
}
console.log('\nDoes the slope add to the flat break (gross excess, variant − H)?');
for (const v of ['P', 'R', 'PR']) {
  const s = slopeTests[v];
  console.log(`  ${v.padEnd(4)} ${pct(s.point)} [${pct(s.lo)}, ${pct(s.hi)}]  p ${s.pOneSided.toFixed(4)}`);
}
console.log(`\nDoes an RSI break first help (P+R − P without it)?  ${pct(leadTest.point)} [${pct(leadTest.lo)}, ${pct(leadTest.hi)}]  p ${leadTest.pOneSided.toFixed(4)}`);
console.log(`\nPrice break by tier (descriptive): ${Object.entries(tiers).map(([t, x]) => `${t} ${pct(x.netExcessVsMatched)} (${x.events})`).join('   ')}`);
console.log(`\nGates (edge p < ${ALPHA_EDGE.toFixed(4)}, both halves and the net return positive; slope p < ${ALPHA_SLOPE}):`);
for (const [v, g] of Object.entries(verdicts)) {
  console.log(`  ${v.padEnd(4)} edge ${g.gateEdge ? 'PASS' : 'fail'}   slope ${g.gateSlope ? 'PASS' : 'fail'}   → ${g.pass ? 'PASS' : 'STOP'}`);
}
console.log(`\nwrote ${out}`);
