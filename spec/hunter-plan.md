# Hunter round: one button, a server that keeps learning, world trends

Asked for: a modern screen with one button that filters the strongest trades and
says which is best and why; for leverage, what 5x, 10x, 20x and 40x mean on
Phantom (Hyperliquid); a watcher that keeps working while the user sleeps,
paper-trades, learns from the past and from its own results, and shows the
trades that won or lost; a meme hunter that watches world news and social
platforms so the user is among the first into a coin named after a trend; a
page of trends that have no coin yet and why one could do well.

Not done, and why: reading X/Twitter (no free API; scraping is against its terms
and gets the server blocked), any source that forbids automated access, real
orders or wallet access (the tools stay read-only), any promise of no losses.

## Decisions (made without asking; easy to reverse)

1. **One ranked list, three kinds.** `engines/picks.js` turns leverage signals,
   memes that passed the safety screen, and launches the radar likes into picks
   with a 0–100 score built from named parts (backtest expectancy, sample size,
   reward to risk, trend, crowding, paper record, safety, entry stage, freshness,
   trend match). The parts are the "why". `comparePicks(a, b)` says why the
   first ranks above the second from the parts that differ most.
2. **Leverage table, not a leverage tip.** `engines/leverage.js` computes, for
   5x/10x/20x/40x, the liquidation price against the plan's stop with
   Hyperliquid's maintenance margin, using the plan's risk-based size: the loss
   at the stop stays the same, only the margin and the distance to liquidation
   change. A step above the coin's maximum is "not available"; liquidation
   before the stop is "liquidated first"; inside 1.5x the stop distance is
   "tight".
3. **Server state survives restarts.** A Railway volume at `/data`; the watcher
   writes there when it exists (`DATA_DIR` overrides), else `.monitor-state`.
4. **Server paper trades for everything.** Leverage: every valid signal of medium
   or strong quality is followed (not only the ones that went out by Telegram).
   Memes and launches: `engines/spotPaper.js` buys on paper at the price seen,
   sells half at 2x (stop to entry), trails the rest 40% under the peak, stops
   at the plan's stop (35% for launches), ends after 24 h (launch) or 72 h
   (meme), and charges 3% for swaps and slippage. Prices are checked every
   minute, so a wick between checks is missed: the page says so.
5. **Learning from every launch.** `engines/launchLearn.js` records a few
   features of each launch 90 s to 20 min after creation (links, kind of X
   link, developer share, launches by the same developer, cloned name, famous
   ticker, first-blocks read, description length, hour, trend match) and labels
   it 24 h later: graduated (a migration arrived) or not. Counts decay with a
   7-day half-life. Once 3000 launches are labelled with at least 30
   graduations, each feature value's graduation rate, shrunk toward the base
   rate (prior weight 200, at least 150 launches per value), moves the radar's
   score by at most ±12 points, with the reason shown.
6. **World trends.** `data/news.js` reads Google Trends (US, GB), Google News
   (top, world), Reddit (popular, CryptoCurrency, memecoins), Hacker News,
   Wikipedia's most read, CoinGecko trending and DexScreener's trending metas,
   each behind a circuit breaker. `engines/narratives.js` counts terms
   (single words and word pairs) across sources, keeps a 24 h baseline, and
   calls a term hot when it is new or growing and seen in two items (one for a
   Google Trends search). A new launch whose name or symbol carries a hot term
   matches it, weighted down for words that many launches use (cat, dog,
   trump). A match moves the launch's score up (up to +8) and sends one alert
   per trend per two hours. Hot trends without a launch in six hours are the
   "before launch" list, with the reasons and any coin already trading.
7. **HTTP API on the watcher.** `GET /health`, `GET /api/v1/snapshot` (picks,
   paper trades, learning, trends, radar summary), JSON, gzip, CORS only for
   the Pages origin, no input but the path. The app reads it with the address
   in settings; without it the new pages explain how to connect.
8. **Telegram commands** for the owner chat only: /top /paper /trends /status
   /help. A 409 from Telegram (another program reads this bot) stops the
   polling and keeps sending.
9. **Screens.** Home becomes the hunt screen: the button, the first pick with
   its reasons and the leverage table, the next picks with why each ranks
   lower, the server's live record. New: trends (`#/trends`), server
   (`#/live`: paper trades won/lost, what it learned). The alerts tab moves
   into More; trends takes its place in the tab bar.

## Checks

- `node --test`: new suites for leverage, picks, spot paper, launch learning,
  narratives, news parsing, the API server, Telegram commands, the hunter.
- Mutation gates on the scoring, learning and exit rules.
- `npm run live:dry` runs the hunter on fixtures.
- `python3 tests/e2e/smoke.py`, updated for the hunt screen and the new pages.
- After deploy: the watcher's log, `/health` and `/api/v1/snapshot` on the
  Railway domain.
