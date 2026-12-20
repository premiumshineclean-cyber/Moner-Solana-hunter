# Implementation plan

Branch: `claude/day-trade-pwa`. No build step: ES modules served as static files from `docs/`.
Tests use Node's built-in runner (`npm test` → `node --test tests/`), no dependencies.

## Tasks

| # | Task | Files | Done when |
|---|---|---|---|
| 1 | Indicators (SMA, EMA, RMA, RSI, MACD, ATR, ADX, Bollinger, StochRSI, VWAP, OBV, Supertrend, Donchian, percent rank) | `docs/js/ta/indicators.js`, `tests/indicators.test.mjs` | values match hand-computed and reference series |
| 2 | Market structure (confirmed pivots, levels, trend, Fibonacci) and timeframe aggregation | `docs/js/ta/structure.js`, `docs/js/ta/mtf.js`, tests | pivots never use bars after their confirmation bar |
| 3 | Risk maths (liquidation, max safe leverage, sizing, fees, funding) | `docs/js/ta/risk.js`, tests | matches Hyperliquid formula; safe leverage keeps liq ≥ 1.5× stop |
| 4 | Strategies + backtester | `docs/js/ta/strategies.js`, `docs/js/ta/backtest.js`, tests | no look-ahead (future bars changed → past trades unchanged), stop-first rule, fees |
| 5 | Data clients with timeout, retry, cache, weight limiter, source health | `docs/js/core/http.js`, `docs/js/core/limiter.js`, `docs/js/data/*.js`, tests with fixtures | parsers handle real sampled responses (missing timeframes, no liquidity, mixed chains, duplicates) |
| 6 | Meme safety screen (port of `screen_token.py`) + RugCheck mapping + plan | `docs/js/engines/memeSafety.js`, `docs/js/engines/memePlan.js`, tests | identical verdicts to the Python script on 2,000 random inputs (differential test run locally) |
| 7 | Engines: perps scan/analyse, meme discover/enrich/rank, alerts | `docs/js/engines/*.js`, tests | ranked output from fixtures |
| 8 | UI (Arabic RTL, mobile): dashboard, leverage list + detail, meme list + detail + "check a token", wallet/positions, watchlist & alerts, journal, calculator, settings, data-source health | `docs/index.html`, `docs/css/app.css`, `docs/js/views/*.js`, `docs/js/main.js` | headless Chrome smoke test at 390×844 with mocked APIs: every screen renders, zero console errors |
| 9 | PWA: manifest, icons, service worker | `docs/manifest.webmanifest`, `docs/sw.js`, `docs/icons/*` | installable; app shell offline |
| 10 | Monitor: GitHub Actions + Telegram/ntfy | `monitor/*.mjs`, `.github/workflows/monitor.yml`, `.github/workflows/ci.yml` | dry run prints alerts with fixtures; workflow skipped unless `MONITOR_ENABLED` |
| 11 | Verification | — | `npm test` green; live run in a real browser shows data from every source; screenshots |

## Verification commands

```bash
npm test                                   # unit + engine tests
python3 tests/e2e/smoke.py                 # headless Chrome, mocked APIs, screenshots
node monitor/scan.mjs --dry-run --fixtures # monitor without network or secrets
```
