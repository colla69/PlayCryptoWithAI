# PlayCryptoWithAI

A multi-strategy crypto trading bot for Binance spot markets.  
Trades a **37-coin USDC portfolio** on 12h candles using a confidence-weighted voting engine with
multi-timeframe filters, BTC-regime gating, cross-asset context, and portfolio-level risk circuit breakers.

> **EU compliance:** All pairs trade against USDC (not USDT).

**Performance (backtest baseline 2026-11-26):** the whole account (scalper + TSM sleeve, $190 +
$10 a week) made **18.9% a year over six years, worst drop 6.5%**. The scalper alone is positive
on every window with drawdowns under 8%, but its deflated Sharpe stays below 0.5: the edge is not
proven. All numbers: **[MEASUREMENTS.md](docs/MEASUREMENTS.md)**.

📖 **[Strategy Documentation](docs/STRATEGY.md)** — signals, filters, sizing, exits  
📖 **[Measurements](docs/MEASUREMENTS.md)** — every backtest result, current and earlier, and what was decided  
📖 **[Technical Documentation](docs/TECHNICAL.md)** — architecture, modules, deployment  
📖 **[TSM Core Study](docs/TREND_CORE_STUDY.md)** — majors trending sleeve research (experimental, live-capable)  
📖 **[Backtester follow-ups](docs/plans/2026-09-backtester-parity-followups.md)** — measurement gaps found by the parity work and the live reconciliation (all fixed 2026-10-24)  
📖 **[Backtester fix status](docs/plans/2026-09-backtester-fix-status.md)** — time-alignment fix: measured results and what is left to ship  
📖 **[One-engine rebuild](docs/plans/2026-10-single-engine-rebuild.md)** — handoff: reconcile the backtester against live, then share one decision core  
📖 **[Other assets and the scalper/sleeve split](docs/plans/2026-11-multi-asset-trend.md)** — results: scalper and sleeve measured apart, the scalper's stop rule, the sleeve buy-back checks, other assets stopped at fees
📖 **[External bots review](docs/EXTERNAL_BOTS_REVIEW.md)** — NostalgiaForInfinity, Freqtrade, NautilusTrader and others: what is worth taking

---

## Quick Start

### Paper Mode (local)
```bash
git clone git@github.com:colla69/PlayCryptoWithAI.git
cd PlayCryptoWithAI
npm install
cp .env.example .env          # fill in Binance API keys (read-only is fine)
npm run paper                  # dashboard on http://localhost:3001
```

### Docker (recommended for servers)
```bash
cp .env.live.example .env      # set PAPER_MODE=false, add Binance keys
docker compose up -d           # dashboard on http://<host>:3001
```

### Upgrade
```bash
git pull && docker compose build && docker compose up -d
```

### Dev Mode (paper, with hot reload)
```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up
```

---

## Dashboard

Live at `http://localhost:3001` — four tabs:

| Tab | Contents |
|-----|----------|
| **Dashboard** | Positions, P&L, trade history, manual close buttons |
| **Signals** | Full signal history with symbol/decision filters, paginated (50–1000) |
| **Tools** | P&L equity curve, deposit tracker with time-weighted return (TWR), 🔄 Refresh Balance |
| **Logs** | Full log viewer with filter and search |

---

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `BINANCE_API_KEY` | — | Binance API key |
| `BINANCE_API_SECRET` | — | Binance API secret |
| `PAPER_MODE` | `true` | `true` = simulate, no real funds |
| `BINANCE_TESTNET` | `false` | Use testnet endpoints |
| `SMOKE_TEST` | `true` | `false` = skip startup connectivity check |
| `DASHBOARD_PORT` | `3001` | Dashboard HTTP port |
| `LOG_LEVEL` | `info` | Winston log level |
| `TELEGRAM_TOKEN` | — | Optional: Telegram bot token for trade notifications |
| `TELEGRAM_CHANNEL_IDS` | — | Optional: comma-separated chat IDs for notifications |
| `TSM_CORE` | `false` | Enable TSM majors trending sleeve (simulates in paper; REAL orders in live). Sizing follows the HWM equity ladder — see STRATEGY.md |
| `SATELLITES` | `false` | Enable the satellite strategies on the free cash (4h breakout, `config.satellites`). Simulates in paper; REAL orders in live |
| `WEBHOOK_PORT` | `3000` | Port of the external-signal webhook (the webhook is off unless `signals.webhook.enabled` is set in `config/default.js`) |
| `CONSOLE_LOG_LEVEL` | `LOG_LEVEL` | Console log level, when it should differ from `LOG_LEVEL` |
| `FILE_LOG_LEVEL` | `debug` | Log level of the daily log files |
| `TWITTER_BEARER_TOKEN` | — | Optional: Twitter signal source |
| `LEADER_API_KEY` / `LEADER_API_SECRET` | — | Optional: copy-trade leader account (read-only keys) |
| `PLAYCRYPTO_RUNTIME_DIR` | cwd | Root for bot state (`data/` state files, `logs/`). Candle caches stay in the checkout. In any test process it defaults to a throwaway temp dir and refuses to resolve inside the checkout, so tests never touch live state; set it for ad-hoc paper boots from a checkout the live container mounts |
| `WEBHOOK_TOKEN` | — | Required to run the external-signal webhook (off by default). Requests must send it as `x-webhook-token`; without the env var the server refuses to start |
| `APCA_API_KEY_ID` / `APCA_API_SECRET_KEY` | — | Stocks research only (branch `feat/stocks`): Alpaca **paper** keys, used for read-only market data by the `src/stocks/` scripts. The crypto bot never reads them; no order is placed with them |
| `SEC_CONTACT_EMAIL` | — | Stocks research only: the contact address `downloadStockFilings.mjs` and `downloadStockFloat.mjs` name in their User-Agent, as the SEC asks of automated readers of EDGAR. Sent to the SEC only; without it the scripts refuse to run |
| `STOCKS_DATA_DIR` | `<checkout>/stocks-data` | Where the stocks scripts keep downloaded mornings, saved scans and the live recordings (`live/<New-York day>/`, written once a minute by `src/scripts/recordStockLive.mjs` from 04:00 to 11:30 New York: movers page, press releases, live prices — no key needed), and share counts, splits and daily volume (`float/`, from `src/scripts/downloadStockFloat.mjs`, read by `runStockPushStudy.mjs`), and the grades a language model gave press-release headlines without seeing prices (`grades/`, written and read by `src/scripts/runStockNewsStudy.mjs`). Outside `data/` on purpose — the live container mounts that folder |

Every variable is listed with a comment in `.env.example` (local) and `.env.live.example` (server).

Telegram alerts now include entry/exit, SL/TP, P&L, held time, and startup mode/filter context.

---

## npm Scripts

| Script | Description |
|---|---|
| `npm start` | Start bot (honours `PAPER_MODE`) |
| `npm run paper` | Force paper mode |
| `npm run backtest:portfolio` | Full 37-coin portfolio backtest |
| `npm run download-history` | Download candle history from Binance |
| `npm run record-gauges` | Daily snapshot of Coin Metrics exchange flows for the forward check (plan doc § H) |
| `npm run optimize` | Per-symbol strategy optimizer |
| `npm run compare` | Strategy comparison across symbols |
| `npm test` | Unit tests (Node test runner) |
| `npm run test:vitest` | Unit tests (Vitest) |
| `npm run test:connection` | Verify Binance API connectivity |

### Backtests

The runners that decide anything apply live's full filter stack on their own
(`FULL_LIVE_FILTERS` in `src/backtester/baselineFramework.js`), so they need no filter flags:

```bash
PAPER_MODE=true node src/scripts/runBaseline.mjs --phase <name>    # multi-window baseline + deflated Sharpe
PAPER_MODE=true node src/scripts/runWalkForward.mjs                # forward-only walk-forward + Monte Carlo
PAPER_MODE=true TSM_CORE=true node src/scripts/runSuperbot.mjs --cell bot --out <file>   # the live engine replayed, whole account
```

`portfolioBacktest.mjs` is the older flag-driven runner. Its defaults differ from live (3 slots,
4h score 0.55, regime sizing off), so set them to live's values:

```bash
PAPER_MODE=true node src/scripts/portfolioBacktest.mjs \
  --mtf4h --mtf4hScore 0.45 --regimeSizing --confSizing \
  --slots 4 --candles 730 --budget 1000
```

See [TECHNICAL.md](docs/TECHNICAL.md) for the scripts.

---

## Portfolio

37 Binance spot USDC pairs:  
BTC, ETH, BNB, SOL, XRP, ADA, DOGE, AVAX, LINK, BCH, LTC, TRX, NEAR, INJ, CRV, LDO, ENS, TIA, SUI, MANTA, JTO, PIXEL, WLD, PEPE, GRAM (formerly TON), RENDER, ENA, ICP, APT, ARB, JUP, ACH, GMX, LSK, PAXG, THETA, VANRY, PAXG, THETA, VANRY

Max 4 concurrent positions (base size 15% of capital each, `risk.maxPositionPct`), sized by ATR and confidence.

---

## Protections

| Layer | Protection | Action |
|-------|-----------|--------|
| Data | Candle series > 24h stale | Symbol skipped for the cycle |
| Entry | Max 4 positions | BUY blocked |
| Entry | 4h momentum < 0.45 | BUY blocked |
| Entry | 15m alignment < 0.30 | BUY blocked |
| Entry | Daily loss > −5% | All trades blocked |
| Entry | BTC < EMA(200) | Size halved |
| Entry | ADX < 15 (chop) | Size halved |
| In-trade | Stop-loss (7.5% default, 9% on some symbols) | IOC limit sell, rest at market |
| In-trade | Take-profit (18% default, per-symbol overrides) | IOC limit sell, rest at market |
| In-trade | Break-even (+10%) | SL locked at entry (persisted to disk) |
| In-trade | Risk-check loop (every 2 min) | Catches stops between 12h signal cycles |
| Ops | Cycle watchdog (30 min) | Telegram alert when the loop stops deciding |
| Ops | Drift monitor (armed, per-trade Sharpe ref 0.4658) | Telegram alert when live diverges from backtest beyond 2 SE |
| Sizing | HWM equity ladder | Sleeve risk steps down as all-time-high equity grows — never back up |

### Timing Architecture

| Loop | Interval | Purpose |
|------|----------|---------|
| Signal cycle | 12h (candle close) | Strategy evaluation + BUY/SELL signals — rescheduled off the wall clock after every run, so a slow or stalled cycle can't drift the loop off candle close |
| Risk-check | 2 min | SL/TP/trailing/BE for open positions |
| Price poll | 5 sec | Dashboard live prices |
| MTF 15m cache | each cycle | Refresh 15m candle cache for filters right after the close |
| MTF 4h cache | each cycle | Refresh 4h candle cache for filters right after the close |
| Balance sync | 5 min | Sync exchange balance + position restore |
| Cycle watchdog | 30 min | Telegram deadman alert if no cycle completes within 1.15× the candle period |

---

## Persistence

| Path | Contents |
|------|----------|
| `data/dashboard_persist.json` | Dashboard state, positions, trades |
| `data/position_state.json` | Stop-loss / HWM / entry per position (survives restarts) |
| `data/signal_history.json` | Signal decision history (max 5000 entries) |
| `data/deposits.json` | Deposit tracker (gitignored, runtime-only) |
| `data/equity_history.json` | Daily equity snapshots — the valuation series TWR chains between |
| `data/filtered_optimization_results.json` | Per-symbol optimizer results (pass/fail) |
| `data/candles/` | Cached OHLCV data (gitignored — see below) |
| `logs/trades.csv` | Trade journal |
| `logs/app-YYYY-MM-DD.log` | Runtime log (DailyRotateFile, 50 MB max, 30 d retention) |

All state files are bind-mounted in Docker, and **none of them are in git** —
`.gitignore` covers `data/*` and `logs/*`. A new server starts with empty state
and rebuilds it rather than inheriting a snapshot:

```bash
npm run download-history -- --timeframe 12h    # and 4h + 15m for the MTF filters
```

Booting without any cache also works: `initializeHistoricalData` cold-starts and
backfills `config.historicalCandles` bars per symbol from Binance. Only the
backtests need the 4h/15m series present up front.

---

## Disclaimer

Educational and research purposes. Paper mode enabled by default. When `PAPER_MODE=false`, real orders are placed on Binance. You are solely responsible for any financial outcome. Past performance does not guarantee future results.
