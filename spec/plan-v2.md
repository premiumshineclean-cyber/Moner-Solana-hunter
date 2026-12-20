# Phase 2 plan

Goal: turn signals into a system the user can verify and manage, still read-only (no orders, no keys).

1. Positions advisor (`#/positions`). Read the Hyperliquid address the user already saved:
   positions, open orders (`frontendOpenOrders`) and fills (`userFills`). For each open position:
   is there a stop, is it beyond liquidation, how many ATRs away is liquidation, R so far, current
   signal and higher-timeframe trend against the position. Rule-based guidance, levels
   danger > exit > protect > watch > hold. Real results: round trips rebuilt from fills (win rate,
   net after fees, per coin). Pure logic in `engines/positions.js`.
2. Paper trading (`#/paper`). Every valid medium/strong signal is logged (setting `paperAuto`) and
   walked forward on 5-minute candles with the app's own rules: limit entries expire after 6 bars,
   stop first inside a bar, stop to entry after target 1, exit at the main target or after 48 bars.
   Compare live expectancy with the backtest. Pure logic in `engines/paper.js`, glue in `paperbook.js`.
3. Robustness (`ta/robust.js`). Walk-forward folds (does the edge hold in each quarter of the
   history?) and a seeded Monte Carlo of the trade sequence at the user's risk % (drawdown
   percentiles, chance of a losing run, chance of a 50% drawdown). Shown in the coin screen.
4. Market context (`engines/context.js`). Predicted funding on Hyperliquid, Binance and Bybit,
   7-day funding history, crowding verdict, order-book walls within 2%, most and least active hours.
5. Telegram monitor. Outcomes of every signal it sent (same paper rules), a daily digest, and a
   position guard for the secret `HL_ADDRESS`: no stop, liquidation near, position opened/closed.

Rules kept from phase 1: closed candles only, fees on both fills, a missing field is never "safe",
tick-rounded prices, nothing signs or sends a transaction.
