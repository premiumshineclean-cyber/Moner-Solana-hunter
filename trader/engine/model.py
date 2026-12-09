"""Direction model and its out-of-sample test (see ml_pipeline/PIPELINE.md).

For each expiry the bot trains a regularised logistic regression that predicts whether the
price at expiry will be above the entry price. It never reports accuracy on data the model
was trained on:

1. Walk-forward: train on the past, predict the next block, slide forward, with a purge gap
   of one expiry so overlapping outcomes cannot leak.
2. The out-of-sample predictions are split in time: the first half (validation) picks the
   confidence threshold, the second half (test) only measures the result.
3. Trades are simulated one at a time: after entering, the next trade waits for expiry, like
   a real trader, so outcomes are not double-counted.
4. Win rates carry a 95% Wilson interval; a signal is "strong" only when the lower bound
   clears the break-even win rate for the payout.
5. Every result is shown next to two baselines scored on the same test rows.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from itertools import pairwise

import numpy as np

THRESHOLDS = (0.0, 0.02, 0.04, 0.06, 0.08, 0.10, 0.13, 0.16)


def breakeven(payout: float) -> float:
    """Win rate needed to break even when a win pays `payout` and a loss costs the stake."""
    return 1.0 / (1.0 + payout)


def expected_value(p: float, payout: float) -> float:
    """Expected profit per 1 unit staked."""
    return p * payout - (1 - p)


def wilson(wins: int, n: int, z: float = 1.96) -> tuple[float, float]:
    if n == 0:
        return 0.0, 1.0
    p = wins / n
    den = 1 + z * z / n
    centre = (p + z * z / (2 * n)) / den
    half = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / den
    return max(0.0, centre - half), min(1.0, centre + half)


def shrink(wins: int, n: int, prior: int = 20) -> float:
    """Win rate pulled towards 50% when the sample is small."""
    return (wins + 0.5 * prior) / (n + prior)


class Logistic:
    """L2-regularised logistic regression fitted by Newton's method (IRLS).

    Standardisation statistics come from the rows passed to `train`, never from the rows
    it later predicts.
    """

    def __init__(self, l2: float = 3.0, iters: int = 10):
        self.l2, self.iters = l2, iters
        self.mu: np.ndarray | None = None
        self.sd: np.ndarray | None = None
        self.w: np.ndarray | None = None

    def _design(self, x: np.ndarray) -> np.ndarray:
        z = (x - self.mu) / self.sd
        return np.column_stack([np.ones(len(z)), z])

    def train(self, x: np.ndarray, y: np.ndarray) -> Logistic:
        self.mu = x.mean(axis=0)
        self.sd = x.std(axis=0)
        self.sd[self.sd < 1e-9] = 1.0
        a = self._design(x)
        w = np.zeros(a.shape[1])
        reg = np.full(a.shape[1], self.l2)
        reg[0] = 1e-6
        for _ in range(self.iters):
            p = 1 / (1 + np.exp(-np.clip(a @ w, -30, 30)))
            grad = a.T @ (p - y) + reg * w
            hess = (a * (p * (1 - p))[:, None]).T @ a + np.diag(reg)
            step = np.linalg.solve(hess, grad)
            w -= step
            if np.abs(step).max() < 1e-6:
                break
        self.w = w
        return self

    def prob(self, x: np.ndarray) -> np.ndarray:
        return 1 / (1 + np.exp(-np.clip(self._design(x) @ self.w, -30, 30)))

    def contributions(
        self, x_row: np.ndarray, names: list[str], top: int = 5
    ) -> list[dict]:
        """The features pushing the current prediction hardest, for the explanation."""
        z = (x_row - self.mu) / self.sd
        contrib = z * self.w[1:]
        order = np.argsort(-np.abs(contrib))[:top]
        return [
            {"feature": names[j], "push": round(float(contrib[j]), 3)}
            for j in order
            if abs(contrib[j]) > 0.02
        ]


@dataclass
class TradeStats:
    trades: int = 0
    wins: int = 0

    @property
    def win_rate(self) -> float | None:
        return self.wins / self.trades if self.trades else None

    def to_dict(self, payout: float) -> dict:
        lo, hi = wilson(self.wins, self.trades)
        wr = self.win_rate
        return {
            "trades": self.trades,
            "wins": self.wins,
            "win_rate": None if wr is None else round(wr, 4),
            "ci_low": round(lo, 4),
            "ci_high": round(hi, 4),
            "ev": None if wr is None else round(expected_value(wr, payout), 4),
        }


def simulate(
    p: np.ndarray, y: np.ndarray, idx: np.ndarray, th: float, horizon: int
) -> tuple[TradeStats, list[int]]:
    """Take a trade whenever confidence >= th, one position at a time.

    Returns the stats and the positions (into p) of the trades taken.
    """
    st = TradeStats()
    taken: list[int] = []
    next_free = -1
    conf = np.abs(p - 0.5)
    for j in range(len(p)):
        if idx[j] < next_free or conf[j] < th or conf[j] == 0:
            continue
        st.trades += 1
        st.wins += int((p[j] > 0.5) == bool(y[j]))
        taken.append(j)
        next_free = idx[j] + horizon
    return st, taken


@dataclass
class ExpiryResult:
    minutes: int
    horizon: int
    p_now: float | None = None
    threshold: float = 0.0
    test: TradeStats = field(default_factory=TradeStats)
    validation: TradeStats = field(default_factory=TradeStats)
    similar: TradeStats = field(
        default_factory=TradeStats
    )  # test trades at >= today's confidence
    baseline: dict = field(default_factory=dict)
    hours: dict[int, list[int]] = field(
        default_factory=dict
    )  # utc hour -> [wins, trades]
    drivers: list[dict] = field(default_factory=list)
    samples: int = 0
    note: str = ""
    model: Logistic | None = None
    test_conf: np.ndarray = field(default_factory=lambda: np.zeros(0))
    test_correct: np.ndarray = field(default_factory=lambda: np.zeros(0, dtype=bool))


def live_predict(res: ExpiryResult, x_row: np.ndarray, names: list[str]) -> None:
    """Prediction for the newest closed candle with the already trained model."""
    if res.model is None:
        return
    if np.isnan(x_row).any():
        res.p_now, res.drivers = None, []
        res.note = "المؤشرات غير مكتملة على آخر شمعة"
        return
    res.p_now = float(res.model.prob(x_row[None, :])[0])
    res.drivers = res.model.contributions(x_row, names)


def similar_stats(res: ExpiryResult) -> None:
    """Test trades whose confidence was at least (about) today's confidence."""
    if res.p_now is None or not len(res.test_conf):
        res.similar = TradeStats()
        return
    sel = res.test_conf >= abs(res.p_now - 0.5) * 0.9
    res.similar = TradeStats(int(sel.sum()), int(res.test_correct[sel].sum()))


def evaluate(
    x: np.ndarray,
    close: np.ndarray,
    times: np.ndarray,
    horizon: int,
    minutes: int,
    names: list[str],
    *,
    warmup: int = 60,
    folds: int = 4,
    min_samples: int = 600,
) -> ExpiryResult:
    """Walk-forward test and live prediction for one expiry (`horizon` candles ahead)."""
    res = ExpiryResult(minutes=minutes, horizon=horizon)
    n = len(close)
    target_idx = np.arange(n - horizon)
    future = close[horizon:]
    now = close[: n - horizon]
    valid = (
        (target_idx >= warmup)
        & ~np.isnan(x[: n - horizon]).any(axis=1)
        & (future != now)
    )
    idx = target_idx[valid]
    y = (future[valid] > now[valid]).astype(float)
    res.samples = len(idx)
    if len(idx) < min_samples:
        res.note = "بيانات غير كافية لاختبار هذه المدة"
        return res

    xi = x[idx]
    start = len(idx) // 2
    bounds = np.linspace(start, len(idx), folds + 1).astype(int)
    p_oos = np.full(len(idx), np.nan)
    for b0, b1 in pairwise(bounds):
        cut = (
            idx[b0] - horizon
        )  # purge: training targets must end before the block starts
        train = idx < cut
        if train.sum() < 200 or b1 <= b0:
            continue
        p_oos[b0:b1] = Logistic().train(xi[train], y[train]).prob(xi[b0:b1])
    oos = np.flatnonzero(~np.isnan(p_oos))
    if len(oos) < 200:
        res.note = "بيانات غير كافية لاختبار هذه المدة"
        return res
    half = len(oos) // 2
    val, test = oos[:half], oos[half:]

    best_th, best_score = THRESHOLDS[0], -1.0
    for th in THRESHOLDS:
        st, _ = simulate(p_oos[val], y[val], idx[val], th, horizon)
        if st.trades < 20:
            continue
        score = wilson(st.wins, st.trades)[0]
        if score > best_score:
            best_th, best_score = th, score
            res.validation = st
    res.threshold = best_th
    res.test, taken = simulate(p_oos[test], y[test], idx[test], best_th, horizon)
    tp, ty = p_oos[test], y[test]
    res.test_conf = np.array([abs(tp[j] - 0.5) for j in taken])
    res.test_correct = np.array(
        [(tp[j] > 0.5) == bool(ty[j]) for j in taken], dtype=bool
    )

    # baselines on the same test rows
    majority = 1.0 if y[: test[0]].mean() >= 0.5 else 0.0
    last_move = np.sign(close[idx[test]] - close[np.maximum(idx[test] - 1, 0)])
    moved = last_move != 0
    res.baseline = {
        "majority": round(float((ty == majority).mean()), 4),
        "momentum": round(
            float(((last_move[moved] > 0) == (ty[moved] > 0.5)).mean()), 4
        )
        if moved.any()
        else None,
    }

    # hour-of-day profile from all out-of-sample trades at the chosen threshold
    _, taken_all = simulate(p_oos[oos], y[oos], idx[oos], best_th, horizon)
    for j in taken_all:
        k = oos[j]
        hour = int(((times[idx[k]] + 60) % 86400) // 3600)
        rec = res.hours.setdefault(hour, [0, 0])
        rec[1] += 1
        rec[0] += int((p_oos[k] > 0.5) == bool(y[k]))

    # live model: retrained on every labelled row, used for the newest candle
    res.model = Logistic().train(xi, y)
    live_predict(res, x[-1], names)
    similar_stats(res)
    return res
