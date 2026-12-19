# Trendline breaks on price and on RSI

**Status (2026-12-19): plan only, nothing built.** Run it on the research PC in a worktree, never
on the live host, one backtest at a time.

## Where the idea comes from

A chart post on BTC daily
([peakd, @chorock](https://peakd.com/hive-167922/@chorock/bitcoin-price-touched-another-downtrend-line-dtf))
draws diagonal downtrend lines on price and on RSI. Its reading: RSI breaks its own downtrend line
first, and the break of the price line follows. The post gives no rules for anchors, closes versus
wicks, retests or invalidation. This plan sets those rules before the first run, so the test cannot
pick the lines afterwards.

## What we have today

- `supportResistance.js` finds swing pivots, but only as horizontal zones.
- `donchian.js` trades a break of the rolling high, which is a flat line.
- No strategy fits a sloped line, and no strategy reads lines on RSI.

## The trap to avoid: pivots are confirmed late

A swing high with a window of `k` bars is known only `k` bars after it prints.
`supportResistance.js` scans pivots up to `data.length - swingWindow`, so it already respects this.
The new code must do the same: a line may use only pivots confirmed by the last closed bar. Add a
test that cuts the series one bar earlier and checks that no line changes retroactively.

## Pre-registration (fix before the first run, then do not tune)

Pivots: swing window `k = 5` bars on each side, on closed 12h candles (`candles.slice(0, -1)`).

| Variant | Rule |
|---|---|
| **P** price line | Downtrend line through the last two confirmed swing highs, the second lower than the first, both within the last 60 bars. BUY when the last closed bar closes above the line by at least 0.5 × ATR(14). SELL on the mirror rule: uptrend line through the last two rising swing lows, close below it by 0.5 × ATR. Otherwise HOLD. |
| **R** RSI line | The same rule on the RSI(14) series, with pivots on RSI values and a margin of 2 RSI points. |
| **P+R** lead | BUY only when P fires and R fired within the previous 6 bars. This is the post's claim. |

Confidence: 0.6 at the threshold, rising linearly to 0.9 at 2 × the margin. No other parameters.

Trial count for the deflated Sharpe: 3 variants, plus every earlier strategy trial already counted
in `docs/MEASUREMENTS.md`.

## Steps

### 1. Cheap event study first (no engine change)

A script in `src/scripts/` reads the cached 12h candles for all 37 symbols, finds every P, R and
P+R BUY, and reports the forward return after 1, 3 and 6 bars. It compares each against random bars
of the same symbol and period, and splits the results into before and after 2024-05.

**Stop here** if no variant beats the random bars by more than its cost (fees + the slippage tier)
in both halves. Write the result into `docs/MEASUREMENTS.md` § What was tested and decided.

### 2. Only if step 1 passes: add the best variant as a voter

- New class in `src/strategies/trendlineBreak.js`, stateless, `analyze(candles)` returning
  `{ name, signal, value, confidence, reason }`.
- Register it in `strategyBuilder.js` (import, `STRATEGY_BUILDERS`, `STRATEGY_REASON_PREFIX`,
  `STRATEGY_TRIGGER_HINTS`), `strategies/index.js` and `strategies/registry.js`.
- It is a voter, not a new gate, so `liveParityInventory.test.js` needs no new row. Aggregator
  parity covers it.
- Tests: the late-pivot test above, a synthetic falling series with a clean break, and a flat
  series that must stay HOLD.
- Add it to the per-symbol combos only through the optimizer (`MIN_TRADES ≥ 8` on the holdout,
  deflated Sharpe ≥ 0.5). Do not hand-pick symbols.

### 3. Validate as for any strategy change

```bash
node --check <changed files>
npm test
PAPER_MODE=true node src/scripts/runBaseline.mjs --phase trendline --stoplight --out <file>   # live set, then the deep set
PAPER_MODE=true TSM_CORE=true node src/scripts/runSuperbot.mjs --cell bot+bo --out <file>
```

## Pass rule

All of these, net of costs, against the 2026-11-26 baseline in `docs/MEASUREMENTS.md`:

1. Risk-adjusted return improves on Y2 **and** on Y1+Y2, on the live set and on the deep set.
2. Max drawdown is not deeper, and the stress stoplight does not get worse.
3. The WR gap stays under 10pp.
4. The whole account (`runSuperbot.mjs`) is not worse.

If any one fails, revert. Do not tune the margins or the window to rescue it: that would be a new
trial, and it goes through pre-registration again.
