# ML pipeline — Moner Trade Bot direction model

Model: per asset and per expiry (1, 2, 3, 5, 10, 15, 30 min), an L2-regularised logistic
regression predicting whether the price at expiry is above the entry price, from 37
technical features of closed 1-minute candles (`trader/engine/features.py`,
`trader/engine/model.py`). It is retrained from live data at most every 15 minutes per asset.

## Override (recorded at the user's request)

- Override: Gate B - user approved skipping to training 2026-12-09 - reason: the build container cannot reach the market data feeds (Binance, Yahoo), so steps 1-2 (data inspection, EDA) and the Gate A/B reviews could not run on real data; the user chose "Build it now" after the missing steps and the risk were explained. The model validates itself out of sample at every retrain instead.

Risk accepted by the user: no human has inspected real data or the model's real
out-of-sample numbers yet. The first live week is a trial: watch the "real performance" tab
(forward-tested signals) on a demo account before trading real money.

## Figures

- Figure 04_walkforward_split.png: a design diagram (not data) of the temporal split: the first half trains, the second half is predicted in 4 forward blocks with a purge gap; the earlier blocks pick the confidence threshold and the later blocks only measure. It matters because it is what keeps the reported win rate out of sample.

Model rationale:
- traits: binary (up/down at expiry), ~4,000-6,000 rows per asset (1m candles, 3-5 days), near-balanced classes, has_datetime, one asset per model (no groups)
- baseline: majority class of the training targets; "repeat the last candle's direction" (naive momentum)
- candidates: L2-regularised logistic regression (chosen: retrains every 15 min for 20+ assets in plain numpy, hard to overfit)
- ruled out: neural nets and deep trees (small, very noisy data; overfit); random split (temporal data, would leak); tuning anything on the test block
- metric: win rate of simulated sequential trades with its 95% Wilson lower bound, against break-even 1/(1+payout); expected value per unit staked

## Prediction contract (step 3)

- Target: `close[t + h] > close[t]` on 1-minute candles, h = expiry in minutes. Exact ties are
  dropped (Pocket Option refunds them).
- Prediction time: close of candle t; entry at the next candle open (about close[t]).
- Information available: candles 0..t only, plus 5m and 15m candles that had fully closed by
  t. Warm-up rows (NaN) are dropped.
- Objective: a direction plus a tested win probability; trade only when the edge stays positive
  after the broker's payout.

## Steps

| # | Step | Status | Result |
|---|---|---|---|
| 1 | Data inspection | skipped (Gate B override) | Not possible in the build container. At runtime: unclosed candles, invalid prices and duplicates are dropped; stale data blocks signals. |
| 2 | EDA | skipped (Gate B override) | Same reason. |
| 3 | Problem definition | done | Contract above. |
| 4 | Cleaning | done (code) | `Candles.from_rows`, `Candles.drop_open`. |
| 5 | Data engineering | done (code) | One row per closed 1m candle; higher timeframes aligned by close time. |
| 6 | Split | done (code) | Temporal, see figure. |
| 7 | Features | done (code) | 37 features; no look-ahead (unit-tested). |
| 8 | Preprocessing | done (code) | Standardisation inside the model, fitted on each training fold only. |
| 9 | Baseline | done (code) | Majority class and naive momentum, scored on the same test rows. |
| 10 | Training | done (code) | Logistic regression by IRLS, L2 = 3. |
| 11 | Tuning | done (code) | Only the confidence threshold, on validation. |
| 12 | Evaluation | runtime | Per expiry: test trades, win rate, Wilson interval, EV at payout, baseline. Shown in the UI. |
| 13 | Error analysis | partial (runtime) | Win rate by UTC hour from out-of-sample trades. |
| 14 | Final test | runtime, per retrain | Test block used once per retrain, after the threshold is fixed. |
| 15 | Deployment | done | `uvicorn trader.app:app --port 8081`. |
| 16 | Monitoring | done | Every issued signal is forward-tested against the real closing price (`trader/tracker.py`, `/api/stats`). Retrain every 15 min. If the forward win rate of "strong" signals stays below break-even over 100+ settled trades, stop trading the signals and revisit the features and model. |
