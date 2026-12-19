# Trendline breaks on price and on RSI

**Status (2026-12-19): rules fixed in this commit, before the first run on real candles.** The
detector, its tests and the event-study script exist; the script has only been run on synthetic
random-walk candles. Run it on the research PC, never on the live host.

## Where the idea comes from

A chart post on BTC daily
([peakd, @chorock](https://peakd.com/hive-167922/@chorock/bitcoin-price-touched-another-downtrend-line-dtf))
draws diagonal downtrend lines on price and on RSI. Its reading: RSI breaks its own downtrend line
first, and the break of the price line follows. The post gives no rules for anchors, closes versus
wicks, retests or invalidation. This plan sets those rules before the first run, so the test cannot
pick the lines afterwards.

## What others measured

Checked 2026-12-19. Nothing here is peer-reviewed evidence for sloped lines; there is none to find.

- **One careful practitioner backtest** ([mql5 blog](https://www.mql5.com/en/blogs/post/782152),
  one author, their own instruments and cost model). Lines through two lower highs, traded once on
  the first hourly close above. On 1,350 H1 trades the break earned +0.007R before costs against
  +0.001R for placebos with a random direction, and −0.078R after costs. **A flat break of the
  second peak earned +0.000R on 1,925 trades: the slope added nothing.** One setting with wide
  pivots passed in 2015–2020 (+0.092R after costs, 530 trades) and fell to −0.0003R in 2021–2026
  (539 trades). Buying the pullback after the break removed the edge. 15-minute bars lost to costs
  everywhere, and daily bars gave too few trades.
- **Technical rules on crypto** (abstracts only: [Annals of Operations Research](https://link.springer.com/article/10.1007/s10479-019-03357-1),
  [Hull](https://hull-repository.worktribe.com/OutputFile/2639834),
  [Glasgow thesis](https://theses.gla.ac.uk/82986/1/2021WeiMingzhePhD.pdf)). Results are mixed:
  one study of about 15,000 rules finds predictability that survives data-snooping corrections,
  another finds none out of sample for Bitcoin, a third puts the profits down to data snooping.
  All of them test moving averages and flat channel breaks, which the Donchian voter and the 4h
  breakout satellite already trade. None tests a sloped line.
- **RSI lines.** Only indicator pages claim that RSI breaks first. No independent test was found.
- **How lines are drawn in code** ([pytrendline](https://github.com/ednunezg/pytrendline) and
  TradingView scripts): pairs of pivots, a minimum gap between anchors, a count of touches, and log
  price for long lines. "More touches, better line" is the usual claim; the backtest above had
  only 49 three-touch cases.
- Not used: Bulkowski's trendline pages refused the fetch. From memory and not re-read: Lo,
  Mamaysky and Wang (2000) found that chart patterns shift the distribution of returns without
  showing a profit after costs, and Osler (2003) explained flat support and resistance by stop and
  take-profit orders clustering at the same prices. Nothing comparable explains a sloped line,
  because two traders rarely draw the same one.

**What this changes in the plan:**

1. The question is no longer "does a break beat random bars". A close above a falling line is an
   up-move by construction. The question is whether the line adds anything over the recent move
   and over the flat break the bot already trades.
2. A line is traded once, on its first break. The first draft fired on every bar above the line.
3. Lines are fitted on log price, so a slope means the same on BTC and on PEPE.
4. No retest entry. It is the classic refinement and the one measured result says it selects the
   breaks that fail.
5. One primary horizon and a test that respects clustering: breaks happen on the same days across
   coins.
6. Both homes are tested: 12h for a voter in the scalper, 4h for a trigger in the breakout
   satellite.

## What we have today

- `supportResistance.js` finds swing pivots, but only as horizontal zones.
- `donchian.js` trades a break of the rolling high, which is a flat line.
- `src/utils/trendlines.js` (new) fits the sloped line. No strategy uses it yet.

## The trap to avoid: pivots are confirmed late

A swing high with a window of `k` bars is known only `k` bars after it prints. `lineBreaks()` uses a
pivot only once it is confirmed. `tests/utils/trendlines.test.js` cuts a series short at every
seventh bar and checks that no earlier event changes.

## Pre-registration (fixed here; changing any line is a new trial)

Pivots: swing window `k = 5` on each side, strict (a tie is not a pivot), on closed candles.

| Variant | Rule |
|---|---|
| **P** price line | Line through the last two confirmed swing highs of log(high), the second lower than the first, the first at most 60 bars back. Event: the first closed bar whose log(close) is above the line by more than 0.5 × ATR(14) / close, with no earlier bar after the first anchor doing so. |
| **R** RSI line | The same rule on RSI(14), pivots and break both on RSI values, margin 2 points. |
| **P+R** lead | A P event with an R event on the same bar or in the 6 bars before it. This is the post's claim. |
| **H** flat control | The same two pivots as P, but the line is flat at the second pivot. Not a hypothesis. |

SELL mirrors (an uptrend line through swing lows, broken downward) are reported but decide
nothing: the bot is long-only, so a SELL can only ever be an exit vote.

**Measurement.** The decision is made on the closed bar; the entry is the next bar's open, as
live. Forward return after 1, 3, 6 and 12 bars; **6 bars is the primary horizon.** Bars are looked
up by timestamp. Costs: 0.1% fee and the symbol's slippage tier, each way.

**Control.** For each event, the other coins at the same timestamp whose 3-bar move in ATR units is
within 0.5 of the event's, leaving out any coin whose own line broke in the last 6 bars. At least
3 are needed, otherwise the event is left out of the test and counted. This control was changed
before any real run: the first version took bars of the same coin around the event, and on a
random walk it showed a "return" of −0.1% to −0.4% where zero is true, because a line exists only
when price fell beforehand. The cross-coin control showed no bias on four synthetic markets.

**Test.** Mean of (event return − costs − control return), with a bootstrap that resamples whole
calendar weeks (5,000 draws, fixed seed).

**Trials:** 3 variants × 2 timeframes = 6, added to the count in `docs/MEASUREMENTS.md`.

## Steps

### 1. Event study (no engine change)

```bash
PAPER_MODE=true node src/scripts/runTrendlineEventStudy.mjs --dir data/candles_deep_2026-08-10 --tf 12h --out <file>
PAPER_MODE=true node src/scripts/runTrendlineEventStudy.mjs --dir data/candles_deep_2026-08-10 --tf 4h  --out <file>
```

The six-year set decides. The live set (`--dir data/candles`) is run as a check and reported.

A variant goes on only if it passes **both** gates on a timeframe:

- **Edge:** the net excess over the control is positive with one-sided p < 0.0083 (0.05 / 6), it
  is positive before and after 2024-05-01, and the plain net return is positive.
- **Slope:** its gross excess is above the flat control H's, one-sided p < 0.05.

**Stop here** if none passes. Write the result into `docs/MEASUREMENTS.md` § What was tested and
decided. Do not move the margin, the window or the horizon to rescue it.

### 2. Only if step 1 passes: build it where it passed

- **12h pass → a voter.** New class in `src/strategies/trendlineBreak.js` on top of
  `lineBreaks()`, stateless, registered in `strategyBuilder.js` (import, `STRATEGY_BUILDERS`,
  `STRATEGY_REASON_PREFIX`, `STRATEGY_TRIGGER_HINTS`), `strategies/index.js` and
  `strategies/registry.js`. It joins a symbol's combo only through the optimizer
  (`MIN_TRADES ≥ 8` on the holdout, deflated Sharpe ≥ 0.5). A voter that fires on one bar per line
  says HOLD the rest of the time, and HOLD counts in the denominator
  (`aggregatorVoting.js`), so it lowers the confidence of every other entry on that symbol. The
  event study cannot see that; the optimizer run can.
- **4h pass → a trigger in the breakout satellite** (`config.satellites.breakout`), next to the
  flat break. That is a live-side entry rule, so it needs its row in
  `tests/backtester/liveParityInventory.test.js` with the backtest counterpart.

### 3. Validate as for any strategy change

```bash
node --check <changed files>
npm test
PAPER_MODE=true node src/scripts/runBaseline.mjs --phase trendline --stoplight --out <file>   # live set, then the deep set
PAPER_MODE=true TSM_CORE=true node src/scripts/runSuperbot.mjs --cell bot+bo --out <file>
```

## Pass rule for shipping

All of these, net of costs, against the 2026-11-26 baseline in `docs/MEASUREMENTS.md`:

1. Risk-adjusted return improves on Y2 **and** on Y1+Y2, on the live set and on the deep set.
2. Max drawdown is not deeper, and the stress stoplight does not get worse.
3. The WR gap stays under 10pp.
4. The whole account (`runSuperbot.mjs`) is not worse.

If any one fails, revert. Do not tune the margins or the window to rescue it: that would be a new
trial, and it goes through pre-registration again.
