# Moner Hunter — design spec

A personal day-trading assistant that runs as an installable web app (PWA) on a phone.
It analyses two markets and turns the analysis into concrete trade plans:

1. **Solana meme coins** — the same tokens Phantom shows, discovered and checked with
   public Solana market data.
2. **Leverage (perps)** — the Hyperliquid markets that Phantom Perps trades on
   (BTC up to 40x and 100+ other coins).

It never places trades, never asks for a private key and never signs anything.
Every signal shows how the same rule performed on that coin's recent history, so the
user sees evidence instead of a promise.

## Hard requirements

| # | Requirement | How it is met |
|---|---|---|
| R1 | Runs on the phone as a web app | Static PWA in `docs/` (GitHub Pages "deploy from branch → /docs"), service worker, manifest, Arabic RTL UI |
| R2 | Meme-coin analysis from Phantom's data | DexScreener + GeckoTerminal + RugCheck (+ optional Jupiter key); the safety screen is a faithful port of the user's `meme-coin-hunter` skill (`screen_token.py`) and its entry/exit/sizing rules |
| R3 | Leverage day trades (e.g. BTC 40x) | Hyperliquid info API + WebSocket (Phantom Perps is a Hyperliquid builder frontend, isolated margin) |
| R4 | Entry and exit advice | Each signal: side, entry, stop, TP1–TP3, R:R, reasons; exit rules for open positions and held tokens |
| R5 | Strong analysis, no guessing | Indicators + market structure + multi-timeframe confluence + funding/order-book context; per-coin backtest with fees, out-of-sample split |
| R6 | Keeps monitoring the market | In-app watchlist alerts while open (notifications, sound, vibration, screen wake lock) and a GitHub Actions scanner every 15 min that sends Telegram / ntfy alerts when configured |
| R7 | Protects the user's income | Position sizing from risk %, liquidation price, max safe leverage per signal, fee cost as % of margin, meme allocation caps, "AVOID" on any hard red flag |
| R8 | No secrets in the repo | Optional keys live only in the phone's localStorage; the monitor reads GitHub secrets |

## Data sources (verified December 2026)

| Source | Use | Limits / notes |
|---|---|---|
| `POST https://api.hyperliquid.xyz/info` | `metaAndAssetCtxs` (markets, mark, funding/hour, OI, volume, maxLeverage), `candleSnapshot` (≤5000 most recent candles), `l2Book`, `clearinghouseState` (positions of the Phantom EVM address) | 1200 weight/min/IP. Weight 2: l2Book, allMids, clearinghouseState; 20: others; candleSnapshot +1 per 60 candles returned |
| `wss://api.hyperliquid.xyz/ws` | live `allMids` | 10 connections, 1000 subscriptions |
| `https://api.dexscreener.com` | `/token-boosts/latest/v1`, `/token-boosts/top/v1`, `/token-profiles/latest/v1`, `/community-takeovers/latest/v1`, `/metas/trending/v1`, `/tokens/v1/solana/{≤30 mints}`, `/latest/dex/search` | 60/min for boosts/profiles/metas, 300/min for pairs. Responses mix chains and repeat tokens: filter `chainId === "solana"` and dedupe. Pump.fun bonding-curve pairs (`dexId: "pumpfun"`) have no `liquidity`; missing timeframes are omitted |
| `https://api.geckoterminal.com/api/v2` | pool OHLCV (`ohlcv_list` = `[ts_sec,o,h,l,c,vol_usd]`, newest first), Solana trending pools | Keyless ≈5 calls/min shared per IP: used only for the token detail chart and one trending call per scan; attribution shown |
| `https://api.rugcheck.xyz/v1/tokens/{mint}/report` | mint/freeze authority, top holders, known accounts (AMM/locker), insider networks, LP lock %, holders, transfer fee, Token-2022 extensions, `rugged` | ~10 KB per token: only for shortlisted tokens and the detail view, cached 10 min |
| `https://api.alternative.me/fng/` | Fear & Greed | — |
| Solana RPC (default public, user can set Helius etc.) | wallet token balances (read-only) | optional |

Fees used in cost and backtest maths: Hyperliquid taker 0.045% + Phantom builder fee 0.05% = **0.095% per fill** (editable).

## Leverage engine

* Candles: 15m entry timeframe; 1h and 4h are aggregated from the same 15m series
  (no extra requests). Higher-timeframe values are taken from the **last closed** HTF bar
  at signal time (no look-ahead).
* Strategies (long and short, evaluated on closed bars only):
  * **Trend pullback** — HTF trend up (EMA50 > EMA200, price above EMA200), ADX > 18,
    pullback into EMA21 with RSI resetting under 50, resume trigger (close > prior high,
    MACD histogram rising). Stop under the pullback low (min 0.6 ATR, max 3 ATR).
  * **Squeeze breakout** — close beyond the 20-bar Donchian channel, relative volume ≥ 1.5,
    Bollinger width in the bottom 30% of the last 100 bars within the previous 10 bars.
  * **Range mean reversion** — ADX < 20, close back inside the Bollinger band after a close
    outside it, RSI < 35 (long) / > 65 (short); target the band middle.
  * **Supertrend momentum** — Supertrend flip in the HTF trend direction with MACD
    confirmation; stop at the Supertrend line.
* Backtest (per coin, per strategy): entry at the **next bar open** with slippage, stop and
  target checked on each later bar's high/low, **stop first when both are hit in one bar**,
  time exit after 48 bars, fees on both sides, one open trade at a time, last 30% of trades
  reported separately as out-of-sample.
* Signal quality: `strong` when out-of-sample expectancy ≥ 0.15R, profit factor ≥ 1.3 and
  ≥ 12 trades in total; `medium` when expectancy > 0 and PF ≥ 1.1; otherwise `weak`
  ("do not trade"). Context (funding extremes, order-book imbalance, HTF disagreement) can
  only lower the quality, never raise it.
* Risk per plan: size from balance × risk % and stop distance; isolated liquidation price
  `liq = entry·(1 − 1/L)/(1 − mmr)` (long) and `entry·(1 + 1/L)/(1 + mmr)` (short) with
  `mmr = 1/(2·maxLeverage)` (Hyperliquid docs); **max safe leverage** keeps the
  liquidation at least 1.5× further than the stop; fees shown as % of margin.

## Meme-coin engine

* Discovery: DexScreener latest + top boosts, latest profiles, community takeovers,
  GeckoTerminal Solana trending pools. Dedupe, Solana only.
* Market metrics per token (best pair by liquidity, else by volume): price, market cap,
  liquidity, volume m5/h1/h6/h24, buys/sells, price change, age, bonding-curve flag,
  socials, boosts.
* Shortlist by a momentum/quality score, then RugCheck for the shortlist.
* **Safety screen** = exact port of `screen_token.py` (same rules, thresholds, verdict
  order: AVOID → INCOMPLETE → CAUTION → PASSED). RugCheck mapping:
  * `mint_revoked` / `freeze_revoked` from authorities being null;
  * `lp_burned_or_locked` from LP locked % ≥ 90 (pump.fun bonding curve counts as locked);
  * `top10_pct` / `max_single_holder_pct` exclude AMM, locker and pool accounts;
  * `dev_pct` from `creatorBalance / supply`;
  * `insiders_pct` (sum) and `cluster_max_pct` (largest) from insider networks;
  * `honeypot` true when Token-2022 extensions can block or seize transfers (transfer hook,
    permanent delegate, pausable, non-transferable, frozen default state) or RugCheck
    reports it; false for plain tokens with no such extension;
  * `buy_tax` / `sell_tax` from the Token-2022 transfer fee;
  * fields RugCheck cannot give (bundles, snipers, dev history, recycled socials, clones)
    stay **unknown** — the verdict says so and links Bubblemaps for a manual check.
* Plan (from the skill): never buy the green candle or the top; entry after a 40–60%
  pull-back from the local top with volume returning, or inside the 0.5–0.618 Fibonacci
  zone; stop −15% to −30%; take the capital out at 2x; ladder 50% at +100% and the rest at
  +300% to +500%; exit everything if the dev or tracked big wallets sell; memes capped at
  10–20% of the portfolio, many small positions.

## One judgement

Every trade, on every screen and in the bot, carries the same judgement (`engines/score.js`,
`engines/judge.js`):

* **Score** 0 to 100 from named factors, scaled by learned weights, then ceilings that no other
  merit can make up for.
* **Recommendation**: suitable at 55 or more (`ENTER_MIN`), not suitable now, or high risk, with the
  reasons and what would change it. When nothing reaches 55 the app says so.
* **Confidence**: how much of what the decision needs is known, fresh and from a reliable source.
  Missing is never safe; where two sources disagree the worse reading counts. Under 55% the score is
  held below the entry line.
* **Explosive potential**, a separate figure that never raises the score.

## Early signals

Stories the world starts talking about, before a coin is named after them: hot or not, the chance of
a launch within 1, 6 and 24 hours, and how sure that is. Every forecast is checked a day later against
the launch stream and the shown rates follow the results. Only public feeds that allow it are read;
X is not scraped. Tragedies are never offered.

## Learning

The server watches every coin it judged for 24 hours (1 h, 4 h, 24 h, highest, lowest) and moves the
factor weights slowly: at least 60 results, steps of 0.05 at most twice a day, limits 0.5 to 1.5, a
test on results the fit never saw, and a way back.

## Monitoring

* In-app: watchlist rules (price above/below, % move, signal change, liquidity drop ≥ 20%,
  dev balance change) checked every 30–60 s while the app is open; notifications through
  the service worker, sound, vibration; optional screen wake lock.
* Background: `.github/workflows/monitor.yml` runs `monitor/scan.mjs` every 15 minutes when
  the repo variable `MONITOR_ENABLED` is `true`. It reuses the same engine modules, keeps
  a small state file in the Actions cache to avoid repeat alerts, and sends to Telegram
  (`TELEGRAM_BOT_TOKEN`, optional `TELEGRAM_CHAT_ID`) and/or ntfy (`NTFY_TOPIC`).

## Security

* All third-party text (token names, descriptions, links) is escaped; only `http(s)` links
  are rendered, with `rel="noopener noreferrer"`.
* Content-Security-Policy: scripts from self only; network to https/wss.
* Read-only wallet access: Phantom `connect()` only to read public addresses, or pasted
  addresses. No transaction or signature request anywhere.

## Out of scope

Auto-trading, custody of keys or funds, guarantees of profit.
