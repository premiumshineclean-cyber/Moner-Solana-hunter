# ATLAS

Map of the code for whoever works on it next. Design and rules: `spec/design.md`.

## Layout

| Path | What it holds |
|---|---|
| `docs/` | The app, served as-is by GitHub Pages (`index.html`, `sw.js`, `manifest.webmanifest`, `css/`, `fonts/`, `icons/`, `vendor/lightweight-charts`) |
| `docs/js/data/` | API access. `http.js` (fetch with timeout, retries, per-source rate limits, cache, source health), `hyperliquid.js`, `solana.js`, `chain.js` (Solana RPC reads for the launch radar, the coin screen and the wallet screen; falls back from Solana's public endpoint to PublicNode), `server.js` (the watcher's read-only snapshot, cached on the phone, polled while a screen shows it), `pumpportal.js` (the one PumpPortal WebSocket, with reconnect and a silence watchdog), `candleStore.js` (candle history up to 5000 bars: IndexedDB in the app, files in the monitor) |
| `docs/js/ta/` | Pure maths, no I/O. `indicators.js`, `structure.js` (pivots, Fibonacci), `mtf.js` (higher-timeframe candles), `strategies.js`, `backtest.js`, `risk.js`, `robust.js` (walk-forward quarters and a seeded Monte Carlo of the trade order) |
| `docs/js/engines/` | Combine data and maths. `perps.js` (scan, plan, live check), `memes.js` (discovery, scoring, analysis), `memeSafety.js` (port of the user's `screen_token.py`), `memePlan.js` (entry zone, stop, exit ladder), `positions.js` (advice per open position, round trips and real results from fills), `paper.js` (paper trades walked on 5-minute candles), `context.js` (funding across venues, crowding, book depth, active hours), `evidence.js` (pooled results, BTC filter, correlation clusters, risk budget), `scoreboard.js` (backtest against paper results, automatic pause), `radar.js` (pure launch maths: stream parser, curve, history, on-chain shares, score, checklist, plan), `radarLive.js` (the running radar: stream, metadata, polls, checks, alerts), `nextAction.js` (the overview's one decision: a position near liquidation, the strongest signal, a clean early launch, a meme that passed, else wait), `picks.js` (every trade on one 0 to 100 scale with its reasons, and why the first beats the second), `leverage.js` (5x/10x/20x/40x table: margin, liquidation, safe or tight or liquidated before the stop), `spotPaper.js` (paper buys of launches and memes: half at 2x, stop to entry, 40% trailing stop, 3% costs), `launchLearn.js` (learns which launch features graduate within 24 h; moves the radar score only once 3000 launches and 30 graduations are labelled), `narratives.js` (world trends: feed parsers, rising terms, launch matching, pre-launch list) |
| `docs/js/` | `app.js` (hash router, event delegation, auto refresh, service worker), `state.js` (scans and cache), `store.js` (settings and user data in localStorage), `monitor.js` (alerts while the app is open), `paperbook.js` (paper trades stored on the phone), `radarRuntime.js` (the app's one radar and its saved history) |
| `docs/js/ui/` | `dom.js` (`html` template that escapes everything), `format.js`, `parts.js` (tickets, rows), `chart.js`, `bus.js` |
| `docs/js/views/` | One module per screen: `render(params)`, optional `mount`/`unmount`, and `actions`/`inputs`/`changes`/`submits` handlers keyed by `data-act`, `data-input`, `data-change`, `data-submit` |
| `monitor/` | `scan.mjs` + `config.json`: the GitHub Actions job (`.github/workflows/monitor.yml`) that sends new signals to Telegram or ntfy. `watch.mjs`: results of the signals it sent, the daily digest, and the position guard for `HL_ADDRESS`. `live.mjs`: the always-on watcher for a server (radar in real time plus the same scan every few minutes). `candleFiles.mjs`: the monitor's candle store. `store.mjs` (data directory: `DATA_DIR`, a Railway volume or `/data`, else `.monitor-state`; atomic JSON writes), `hunter.mjs` (paper trades, learning, trends and picks on the server; the snapshot), `api.mjs` (read-only HTTP: `/health`, `/api/v1/snapshot`, CORS for the app only, rate limit, gzip), `telegram.mjs` (owner-only bot commands) |
| `tests/` | `node --test` suites, the API mock `mock-api.js`, Python-generated reference fixtures, and `e2e/smoke.py` |

## How a leverage signal is made

`scanPerps` → `markets()` + `candles()` per market → `buildContext` (indicators + closed higher-timeframe bars) → `evaluateStrategy` backtests each strategy on that market (fees, slippage, next-open entries, stop first) → only strategies rated medium or strong may signal → `activeSignal` (last 6 bars) → `applyLive` (forming candle and live price can stop, complete or invalidate it) → `perpPlan` (tick-rounded prices, max safe leverage, size, liquidation, funding).

## How a strategy earns its grade

`classifyQuality` (`ta/backtest.js`) rates nothing under 10 trades or without a profit factor of 1.1, and gives medium only from 30 trades with a positive recent stretch; the strategy's result pooled across all markets (`evidence.js`, 100 trades or more) can confirm or veto. Per strategy, the backtest split by the daily BTC trend sets the BTC filter to block, allow or warn once each side has 30 trades. Signals whose last 200 log returns correlate at 0.75 or more form one cluster, counted as one bet, and `riskBudget` holds total open risk under `maxOpenRiskPct`. `scoreboard.js` pauses a strategy once it has 20 paper trades and their expectancy is not positive; `strategyOverride` in settings forces it on or off.

## How a position is advised

`account()` + `openOrders()` (read-only) → `protection()` finds the closing stop and take profits → `advise()` ranks rules into `danger > exit > protect > watch > hold`: no or partial stop, stop past liquidation, liquidation within 2 ATR or already reached, opposite valid signal with the daily trend against (exit), 2R (take half) and 1R (stop to entry). A suggested stop sits behind the last 30-bar swing, is pulled inside liquidation, and never lets a 1R winner turn into a loss. The same rules drive the monitor's position alerts.

## How a meme coin is judged

`scanMemes` → DexScreener boosts/profiles/takeovers + GeckoTerminal trending/new → filters (liquidity, market cap, volume, age) → `scoreToken` → `screenToken` (RugCheck + pair data + optional trench.bot → `screenAr`) → `memePlan` on GeckoTerminal 5-minute candles. A missing safety field gives "incomplete", never "passed". On a coin's screen, the on-chain check (`launchForensics`, then `applyOnchain`) fills bundle and sniper shares the other sources left empty, measured against the token's own supply.

## How a launch is hunted

`openStream` (PumpPortal: new tokens and migrations) → `parsePumpMessage` → `noteLaunch` (launches by the same creator, name clones) → metadata from IPFS → DexScreener every 30 s (`marketFromPairs`, `applyMarket`: price, curve progress, migration) and project news every 90 s → `scoreLaunch` (0 to 100, flags each citing a rule and its video count) → a promising launch gets `launchForensics` (bundle = others' buys in the creation slot, snipers = the next 3 slots, developer balance, top 10 without the curve or pool) before its alert. Its first blocks are read 12 s after creation (`earlySignatures`, while it still has few trades; it pages back to the creation and is tried once more 30 s later when the node failed or had not caught up) and the check uses that read, because a promising launch usually has thousands of trades by then, too many to page back to its creation; the watcher pages further back (`forensicsPages`) and reads more early trades (`forensicsMaxTx`) than the phone. A launch the check still cannot measure (too many trades, as with most coins first seen at graduation, or the node failing) gets the meme section's safety screen instead (`screenToken`: RugCheck and trench.bot), which counts in its score, its alert and its page. The watcher logs a health line after each scan: launches, early reads by outcome, checks by outcome and safety screens by verdict. Program-derived addresses (off the ed25519 curve, `isOnCurve`) are never buyers or holders: the bonding curve, a pool, Mayhem Mode's agent. Supply comes from the chain; a pump.fun coin with 2e9 is a Mayhem coin and is measured against the public 1e9. A reading above 100% is refused. A ticker in `FAMOUS_TICKERS` is flagged as a copy. `launchPlan` gives size, entry, exits at 2x and up, and stops. Followed wallets are polled every 60 s (`walletBuys`). The same `createRadar` runs in the app and in `monitor/live.mjs`.

## How the best trade is picked

`buildPicks` scores each candidate in parts that each say why: a perp signal by its backtest grade, its out-of-sample expectancy, sample size, reward to risk after fees, the higher-timeframe trend, the crowd, its correlation cluster, how late it is and its strategy's server paper results; a launch (first 30 min, not danger) by its radar score, checklist and age; a meme by its safety screen, momentum, entry stage, liquidity, community and age. Each kind is capped (perp 100, meme 85, launch 80) because only perps carry a tested record. `comparePicks` writes why the first beats the second. The home screen (`views/hunt.js`) shows the newer of the phone's own scan and the server's.

## How the watcher learns

`createHunter` (in `monitor/live.mjs`) registers every launch seen between 90 s and 20 min old, marks it graduated when the radar sees its migration, and labels it after 24 h (`launchLearn.js`, weights halve every 7 days). The same scan that alerts also opens server paper trades: every valid medium or strong perp signal (`trackDelivered`, sent or not) and spot trades for launch picks scoring 50 or more and memes inside their entry zone (`spotPaper.js`, prices from DexScreener every minute). State lives in the data directory, so a volume keeps it across deploys.

## How world trends reach a launch

Every 10 min `newsTick` reads the feeds (a failing feed rests 10 min, doubling to 2 h), `termsOf` keeps distinctive words and two-word phrases (everyday headline words, verbs and first names never stand alone, `COMMON` and `FIRST_NAMES`), `phraseOf` keeps short whole titles that are not fixtures, `updateTrends` keeps a slow average per term, and `hotTerms` keeps terms rising on two or more kinds of source, or on a trend feed; before 12 ticks only the trend feeds count and the pre-launch list stays empty. Launches are matched against the full list (`dedupe: false`), the page shows the deduplicated one. A new launch whose name or ticker matches a hot non-crypto term gets up to 8 points, less when copies already exist, and the first three on a term send an alert, only after two hours of warm-up. Terms with no coin yet form the pre-launch list, checked against DexScreener for existing coins.

## Extending

- New strategy: add a function and an entry to `STRATEGIES` in `docs/js/ta/strategies.js`; it is backtested and gated automatically. Use only data at or before bar `i`.
- New data source: add a limiter in `http.js`, a wrapper in `data/`, and a row in the sources screen (`views/more.js`).
- New screen: a module in `views/`, a route in `app.js`, and its file in the `SHELL` list in `sw.js` (a test fails if a file is missing from that list).

## Checks

`npm test` · `python3 tests/e2e/smoke.py` · `npm run monitor:dry` · `npm run live:dry`
