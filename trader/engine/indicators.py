"""Technical indicators over numpy arrays.

Every value at index i uses only data up to and including bar i (no look-ahead), and the
warm-up period is NaN rather than a made-up number.
"""

from __future__ import annotations

import numpy as np
from numpy.lib.stride_tricks import sliding_window_view

NaN = np.nan


def ema(x: np.ndarray, n: int) -> np.ndarray:
    out = np.full(len(x), NaN)
    if len(x) < n:
        return out
    k = 2.0 / (n + 1)
    out[n - 1] = prev = float(np.mean(x[:n]))
    for i in range(n, len(x)):
        prev = prev + k * (x[i] - prev)
        out[i] = prev
    return out


def wilder(x: np.ndarray, n: int) -> np.ndarray:
    """Wilder's smoothing (RMA), seeded with the simple mean of the first n values."""
    out = np.full(len(x), NaN)
    if len(x) < n:
        return out
    out[n - 1] = prev = float(np.mean(x[:n]))
    for i in range(n, len(x)):
        prev = (prev * (n - 1) + x[i]) / n
        out[i] = prev
    return out


def sma(x: np.ndarray, n: int) -> np.ndarray:
    out = np.full(len(x), NaN)
    if len(x) >= n:
        cs = np.cumsum(np.r_[0.0, x])
        out[n - 1 :] = (cs[n:] - cs[:-n]) / n
    return out


def rolling_std(x: np.ndarray, n: int) -> np.ndarray:
    out = np.full(len(x), NaN)
    if len(x) >= n:
        out[n - 1 :] = sliding_window_view(x, n).std(axis=1)
    return out


def rolling_max(x: np.ndarray, n: int) -> np.ndarray:
    out = np.full(len(x), NaN)
    if len(x) >= n:
        out[n - 1 :] = sliding_window_view(x, n).max(axis=1)
    return out


def rolling_min(x: np.ndarray, n: int) -> np.ndarray:
    out = np.full(len(x), NaN)
    if len(x) >= n:
        out[n - 1 :] = sliding_window_view(x, n).min(axis=1)
    return out


def rsi(c: np.ndarray, n: int = 14) -> np.ndarray:
    out = np.full(len(c), NaN)
    if len(c) <= n:
        return out
    d = np.diff(c)
    gain = wilder(np.clip(d, 0, None), n)
    loss = wilder(np.clip(-d, 0, None), n)
    with np.errstate(divide="ignore", invalid="ignore"):
        rs = gain / loss
        val = 100 - 100 / (1 + rs)
    val = np.where(loss == 0, np.where(gain == 0, 50.0, 100.0), val)
    out[1:] = val
    return out


def macd(c: np.ndarray, fast: int = 12, slow: int = 26, signal: int = 9):
    line = ema(c, fast) - ema(c, slow)
    sig = np.full(len(c), NaN)
    valid = np.flatnonzero(~np.isnan(line))
    if len(valid):
        sig[valid[0] :] = ema(line[valid[0] :], signal)
    return line, sig, line - sig


def bollinger(c: np.ndarray, n: int = 20, k: float = 2.0):
    mid = sma(c, n)
    sd = rolling_std(c, n)
    upper, lower = mid + k * sd, mid - k * sd
    with np.errstate(divide="ignore", invalid="ignore"):
        pct_b = (c - lower) / (upper - lower)
        width = (upper - lower) / mid
    return mid, upper, lower, pct_b, width


def true_range(h: np.ndarray, lo: np.ndarray, c: np.ndarray) -> np.ndarray:
    prev = np.r_[c[0], c[:-1]]
    return np.maximum(h - lo, np.maximum(np.abs(h - prev), np.abs(lo - prev)))


def atr(h: np.ndarray, lo: np.ndarray, c: np.ndarray, n: int = 14) -> np.ndarray:
    return wilder(true_range(h, lo, c), n)


def stochastic(
    h: np.ndarray,
    lo: np.ndarray,
    c: np.ndarray,
    n: int = 14,
    k_smooth: int = 3,
    d: int = 3,
):
    hh, ll = rolling_max(h, n), rolling_min(lo, n)
    with np.errstate(divide="ignore", invalid="ignore"):
        raw = np.where(hh > ll, 100 * (c - ll) / (hh - ll), 50.0)
    k = sma(np.nan_to_num(raw, nan=50.0), k_smooth)
    k[: n + k_smooth - 2] = NaN
    dline = sma(np.nan_to_num(k, nan=50.0), d)
    dline[: n + k_smooth + d - 3] = NaN
    return k, dline


def williams_r(h: np.ndarray, lo: np.ndarray, c: np.ndarray, n: int = 14) -> np.ndarray:
    hh, ll = rolling_max(h, n), rolling_min(lo, n)
    with np.errstate(divide="ignore", invalid="ignore"):
        return np.where(hh > ll, -100 * (hh - c) / (hh - ll), -50.0)


def cci(h: np.ndarray, lo: np.ndarray, c: np.ndarray, n: int = 20) -> np.ndarray:
    tp = (h + lo + c) / 3
    out = np.full(len(c), NaN)
    if len(c) >= n:
        win = sliding_window_view(tp, n)
        mean = win.mean(axis=1)
        mad = np.abs(win - mean[:, None]).mean(axis=1)
        with np.errstate(divide="ignore", invalid="ignore"):
            out[n - 1 :] = np.where(mad > 0, (tp[n - 1 :] - mean) / (0.015 * mad), 0.0)
    return out


def adx(h: np.ndarray, lo: np.ndarray, c: np.ndarray, n: int = 14):
    """Returns (adx, +DI, -DI)."""
    up = np.r_[0.0, np.diff(h)]
    down = np.r_[0.0, -np.diff(lo)]
    plus_dm = np.where((up > down) & (up > 0), up, 0.0)
    minus_dm = np.where((down > up) & (down > 0), down, 0.0)
    tr = wilder(true_range(h, lo, c), n)
    with np.errstate(divide="ignore", invalid="ignore"):
        pdi = 100 * wilder(plus_dm, n) / tr
        mdi = 100 * wilder(minus_dm, n) / tr
        dx = 100 * np.abs(pdi - mdi) / (pdi + mdi)
    dx = np.nan_to_num(dx, nan=0.0)
    out = np.full(len(c), NaN)
    if len(c) >= 2 * n:
        out[2 * n - 2 :] = wilder(dx[n - 1 :], n)[n - 1 :]
    return out, pdi, mdi


def supertrend(
    h: np.ndarray, lo: np.ndarray, c: np.ndarray, n: int = 10, mult: float = 3.0
) -> np.ndarray:
    """Direction: +1 uptrend, -1 downtrend, NaN during warm-up."""
    a = atr(h, lo, c, n)
    hl2 = (h + lo) / 2
    upper, lower = hl2 + mult * a, hl2 - mult * a
    out = np.full(len(c), NaN)
    fu = fl = NaN
    direction = 1.0
    for i in range(len(c)):
        if np.isnan(a[i]):
            continue
        if np.isnan(fu):
            fu, fl = upper[i], lower[i]
        else:
            fu = upper[i] if upper[i] < fu or c[i - 1] > fu else fu
            fl = lower[i] if lower[i] > fl or c[i - 1] < fl else fl
        if direction > 0 and c[i] < fl:
            direction = -1.0
        elif direction < 0 and c[i] > fu:
            direction = 1.0
        out[i] = direction
    return out


def streak(c: np.ndarray, o: np.ndarray) -> np.ndarray:
    """Signed count of consecutive same-colour candles ending at each bar."""
    color = np.sign(c - o)
    out = np.zeros(len(c))
    for i in range(len(c)):
        if color[i] == 0:
            out[i] = 0
        elif i and np.sign(out[i - 1]) == color[i]:
            out[i] = out[i - 1] + color[i]
        else:
            out[i] = color[i]
    return out


def engulfing(o: np.ndarray, c: np.ndarray) -> np.ndarray:
    """+1 bullish engulfing, -1 bearish engulfing, 0 otherwise."""
    out = np.zeros(len(c))
    po, pc = np.r_[o[0], o[:-1]], np.r_[c[0], c[:-1]]
    bull = (pc < po) & (c > o) & (c >= po) & (o <= pc)
    bear = (pc > po) & (c < o) & (c <= po) & (o >= pc)
    out[bull] = 1
    out[bear] = -1
    out[0] = 0
    return out
