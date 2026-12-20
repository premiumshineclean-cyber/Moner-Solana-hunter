# ATLAS

Map of the code for whoever works on it next. Design and rules: `spec/design.md`.

## Layout

| Path | What it holds |
|---|---|
| `docs/` | The app, served as-is by GitHub Pages (`index.html`, `sw.js`, `manifest.webmanifest`, `css/`, `fonts/`, `icons/`, `vendor/lightweight-charts`) |
| `docs/js/data/` | API access. `http.js` (fetch with timeout, retries, per-source rate limits, cache, source health), `hyperliquid.js`, `solana.js` |
| `docs/js/ta/` | Pure maths, no I/O. `indicators.js`, `structure.js` (pivots, Fibonacci), `mtf.js` (higher-timeframe candles), `strategies.js`, `backtest.js`, `risk.js`, `robust.js` (walk-forward quarters and a seeded Monte Carlo of the trade order) |
| `docs/js/engines/` | Combine data and maths. `perps.js` (scan, plan, live check), `memes.js` (discovery, scoring, analysis), `memeSafety.js` (port of the user's `screen_token.py`), `memePlan.js` (entry zone, stop, exit ladder), `positions.js` (advice per open position, round trips and real results from fills), `paper.js` (paper trades walked on 5-minute candles), `context.js` (funding across venues, crowding, book depth, active hours) |
| `docs/js/` | `app.js` (hash router, event delegation, auto refresh, service worker), `state.js` (scans and cache), `store.js` (settings and user data in localStorage), `monitor.js` (alerts while the app is open), `paperbook.js` (paper trades stored on the phone) |
| `docs/js/ui/` | `dom.js` (`html` template that escapes everything), `format.js`, `parts.js` (tickets, rows), `chart.js`, `bus.js` |
| `docs/js/views/` | One module per screen: `render(params)`, optional `mount`/`unmount`, and `actions`/`inputs`/`changes`/`submits` handlers keyed by `data-act`, `data-input`, `data-change`, `data-submit` |
| `monitor/` | `scan.mjs` + `config.json`: the GitHub Actions job (`.github/workflows/monitor.yml`) that sends new signals to Telegram or ntfy. `watch.mjs`: results of the signals it sent, the daily digest, and the position guard for `HL_ADDRESS` |
| `tests/` | `node --test` suites, the API mock `mock-api.js`, Python-generated reference fixtures, and `e2e/smoke.py` |

## How a leverage signal is made

`scanPerps` → `markets()` + `candles()` per market → `buildContext` (indicators + closed higher-timeframe bars) → `evaluateStrategy` backtests each strategy on that market (fees, slippage, next-open entries, stop first) → only strategies rated medium or strong may signal → `activeSignal` (last 6 bars) → `applyLive` (forming candle and live price can stop, complete or invalidate it) → `perpPlan` (tick-rounded prices, max safe leverage, size, liquidation, funding).

## How a position is advised

`account()` + `openOrders()` (read-only) → `protection()` finds the closing stop and take profits → `advise()` ranks rules into `danger > exit > protect > watch > hold`: no or partial stop, stop past liquidation, liquidation within 2 ATR or already reached, opposite valid signal with the daily trend against (exit), 2R (take half) and 1R (stop to entry). A suggested stop sits behind the last 30-bar swing, is pulled inside liquidation, and never lets a 1R winner turn into a loss. The same rules drive the monitor's position alerts.

## How a meme coin is judged

`scanMemes` → DexScreener boosts/profiles/takeovers + GeckoTerminal trending/new → filters (liquidity, market cap, volume, age) → `scoreToken` → `screenToken` (RugCheck + pair data + optional trench.bot → `screenAr`) → `memePlan` on GeckoTerminal 5-minute candles. A missing safety field gives "incomplete", never "passed".

## Extending

- New strategy: add a function and an entry to `STRATEGIES` in `docs/js/ta/strategies.js`; it is backtested and gated automatically. Use only data at or before bar `i`.
- New data source: add a limiter in `http.js`, a wrapper in `data/`, and a row in the sources screen (`views/more.js`).
- New screen: a module in `views/`, a route in `app.js`, and its file in the `SHELL` list in `sw.js` (a test fails if a file is missing from that list).

## Checks

`npm test` · `python3 tests/e2e/smoke.py` · `npm run monitor:dry`
