"""Feature matrix for the model, and the readable technical summary shown to the trader.

Row i describes the market at the close of candle i using candles 0..i only, including
higher-timeframe (5m, 15m) candles that had fully closed by then.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from . import indicators as ind
from .candles import Candles, resample


@dataclass
class Indicators:
    ema9: np.ndarray
    ema21: np.ndarray
    ema50: np.ndarray
    rsi: np.ndarray
    macd: np.ndarray
    macd_sig: np.ndarray
    macd_hist: np.ndarray
    bb_mid: np.ndarray
    bb_up: np.ndarray
    bb_low: np.ndarray
    bb_pct: np.ndarray
    bb_width: np.ndarray
    stoch_k: np.ndarray
    stoch_d: np.ndarray
    willr: np.ndarray
    cci: np.ndarray
    adx: np.ndarray
    pdi: np.ndarray
    mdi: np.ndarray
    atr: np.ndarray
    supertrend: np.ndarray
    streak: np.ndarray
    engulf: np.ndarray


def compute(c: Candles) -> Indicators:
    mid, up, low, pct, width = ind.bollinger(c.c)
    line, sig, hist = ind.macd(c.c)
    k, d = ind.stochastic(c.h, c.l, c.c)
    adx, pdi, mdi = ind.adx(c.h, c.l, c.c)
    return Indicators(
        ema9=ind.ema(c.c, 9),
        ema21=ind.ema(c.c, 21),
        ema50=ind.ema(c.c, 50),
        rsi=ind.rsi(c.c),
        macd=line,
        macd_sig=sig,
        macd_hist=hist,
        bb_mid=mid,
        bb_up=up,
        bb_low=low,
        bb_pct=pct,
        bb_width=width,
        stoch_k=k,
        stoch_d=d,
        willr=ind.williams_r(c.h, c.l, c.c),
        cci=ind.cci(c.h, c.l, c.c),
        adx=adx,
        pdi=pdi,
        mdi=mdi,
        atr=ind.atr(c.h, c.l, c.c),
        supertrend=ind.supertrend(c.h, c.l, c.c),
        streak=ind.streak(c.c, c.o),
        engulf=ind.engulfing(c.o, c.c),
    )


def _lag(x: np.ndarray, k: int) -> np.ndarray:
    out = np.full(len(x), np.nan)
    if k < len(x):
        out[k:] = x[:-k]
    return out


def _htf(base: Candles, minutes: int) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Trend, RSI and SuperTrend of the higher timeframe, aligned to base bars without look-ahead."""
    n = len(base)
    trend = np.full(n, np.nan)
    rsi = np.full(n, np.nan)
    st = np.full(n, np.nan)
    hc = resample(base, minutes)
    if len(hc) < 30:
        return trend, rsi, st
    hi = compute(hc)
    with np.errstate(divide="ignore", invalid="ignore"):
        htrend = (hi.ema9 - hi.ema21) / hi.atr
    close_times = hc.t + hc.interval
    idx = np.searchsorted(close_times, base.t + base.interval, side="right") - 1
    ok = idx >= 0
    trend[ok] = htrend[idx[ok]]
    rsi[ok] = hi.rsi[idx[ok]]
    st[ok] = hi.supertrend[idx[ok]]
    return trend, rsi, st


FEATURE_NAMES = [
    "ret_1",
    "ret_3",
    "ret_5",
    "ret_15",
    "ema9_21",
    "ema21_50",
    "close_ema50",
    "ema21_slope",
    "rsi",
    "rsi_slope",
    "macd_hist",
    "macd_hist_chg",
    "bb_pct",
    "bb_width",
    "stoch_k",
    "stoch_kd",
    "willr",
    "cci",
    "adx_signed",
    "adx",
    "supertrend",
    "streak",
    "engulfing",
    "body",
    "upper_wick",
    "lower_wick",
    "donchian",
    "atr_regime",
    "htf5_trend",
    "htf5_rsi",
    "htf15_trend",
    "htf15_st",
    "hour_sin",
    "hour_cos",
    "volume",
    "range_rsi",
    "range_bb",
]


def build(c: Candles) -> tuple[np.ndarray, Indicators]:
    """Feature matrix (len(c) x len(FEATURE_NAMES)); rows in warm-up contain NaN."""
    i = compute(c)
    a = i.atr
    with np.errstate(divide="ignore", invalid="ignore"):

        def norm(x):
            return x / a

        rng = c.h - c.l
        body = np.where(rng > 0, (c.c - c.o) / rng, 0.0)
        upper = np.where(rng > 0, (c.h - np.maximum(c.o, c.c)) / rng, 0.0)
        lower = np.where(rng > 0, (np.minimum(c.o, c.c) - c.l) / rng, 0.0)
        hh, ll = ind.rolling_max(c.h, 20), ind.rolling_min(c.l, 20)
        donch = np.where(hh > ll, (c.c - ll) / (hh - ll) - 0.5, 0.0)
        donch[np.isnan(hh)] = np.nan
        atr_regime = np.log(a / ind.sma(np.nan_to_num(a, nan=0.0), 100))
        width_regime = np.log(
            i.bb_width / ind.sma(np.nan_to_num(i.bb_width, nan=0.0), 100)
        )
        if c.v.any():
            lv = np.log1p(c.v)
            vol = lv - ind.sma(lv, 50)
        else:
            vol = np.zeros(len(c))
        adx_signed = (i.adx / 50) * np.sign(i.pdi - i.mdi)
    h5_trend, h5_rsi, _ = _htf(c, 5) if c.interval < 300 else (np.zeros(len(c)),) * 3
    h15_trend, _, h15_st = _htf(c, 15) if c.interval < 900 else (np.zeros(len(c)),) * 3
    hour = ((c.t + c.interval) % 86400) / 3600.0
    ranging = (i.adx < 20).astype(float)
    rsi_dev = i.rsi / 100 - 0.5
    bb_dev = np.clip(i.bb_pct, -0.5, 1.5) - 0.5
    cols = [
        norm(c.c - _lag(c.c, 1)),
        norm(c.c - _lag(c.c, 3)),
        norm(c.c - _lag(c.c, 5)),
        norm(c.c - _lag(c.c, 15)),
        norm(i.ema9 - i.ema21),
        norm(i.ema21 - i.ema50),
        norm(c.c - i.ema50),
        norm(i.ema21 - _lag(i.ema21, 3)),
        rsi_dev,
        (i.rsi - _lag(i.rsi, 3)) / 100,
        norm(i.macd_hist),
        norm(i.macd_hist - _lag(i.macd_hist, 1)),
        bb_dev,
        width_regime,
        i.stoch_k / 100 - 0.5,
        (i.stoch_k - i.stoch_d) / 100,
        i.willr / 100 + 0.5,
        i.cci / 200,
        adx_signed,
        i.adx / 50,
        i.supertrend,
        np.clip(i.streak, -6, 6) / 6,
        i.engulf,
        body,
        upper,
        lower,
        donch,
        atr_regime,
        h5_trend,
        (h5_rsi / 100 - 0.5) if c.interval < 300 else h5_rsi,
        h15_trend,
        h15_st,
        np.sin(2 * np.pi * hour / 24),
        np.cos(2 * np.pi * hour / 24),
        vol,
        ranging * rsi_dev,
        ranging * bb_dev,
    ]
    x = np.column_stack(cols).astype(float)
    x[np.isinf(x)] = np.nan
    return np.clip(x, -6, 6), i


# ---------- readable summary ----------


def _f(x: float, nd: int = 1) -> float | None:
    return None if x is None or np.isnan(x) else round(float(x), nd)


def technical_summary(c: Candles, i: Indicators) -> dict:
    """Classic indicator votes at the last closed candle, explained in Arabic."""
    k = len(c) - 1
    votes: list[dict] = []

    def vote(name: str, value, v: int, text: str) -> None:
        votes.append({"name": name, "value": value, "vote": v, "text": text})

    e9, e21, e50 = i.ema9[k], i.ema21[k], i.ema50[k]
    if not np.isnan(e50):
        if e9 > e21 > e50:
            vote("EMA 9/21/50", "صاعد", 1, "المتوسطات مرتبة صعودًا (9 فوق 21 فوق 50)")
        elif e9 < e21 < e50:
            vote("EMA 9/21/50", "هابط", -1, "المتوسطات مرتبة هبوطًا (9 تحت 21 تحت 50)")
        else:
            vote("EMA 9/21/50", "متداخل", 0, "المتوسطات متداخلة: لا اتجاه واضح")
    st = i.supertrend[k]
    if not np.isnan(st):
        vote(
            "SuperTrend",
            "صاعد" if st > 0 else "هابط",
            int(st),
            "سوبر ترند " + ("صاعد" if st > 0 else "هابط"),
        )
    adx, pdi, mdi = i.adx[k], i.pdi[k], i.mdi[k]
    trending = not np.isnan(adx) and adx >= 25
    if not np.isnan(adx):
        d = 1 if pdi > mdi else -1
        if adx >= 20:
            vote(
                "ADX",
                _f(adx),
                d,
                f"اتجاه {'قوي' if adx >= 25 else 'متوسط'} (ADX {adx:.0f}) لصالح {'المشترين' if d > 0 else 'البائعين'}",
            )
        else:
            vote("ADX", _f(adx), 0, f"سوق عرضي بلا اتجاه (ADX {adx:.0f})")
    r = i.rsi[k]
    if not np.isnan(r):
        if r >= 70:
            vote(
                "RSI 14",
                _f(r),
                0 if trending else -1,
                f"تشبع شرائي (RSI {r:.0f})"
                + (" لكن الاتجاه قوي" if trending else ": احتمال ارتداد هابط"),
            )
        elif r <= 30:
            vote(
                "RSI 14",
                _f(r),
                0 if trending else 1,
                f"تشبع بيعي (RSI {r:.0f})"
                + (" لكن الاتجاه قوي" if trending else ": احتمال ارتداد صاعد"),
            )
        else:
            vote(
                "RSI 14",
                _f(r),
                1 if r > 55 else -1 if r < 45 else 0,
                f"RSI {r:.0f} "
                + (
                    "فوق 50: زخم صاعد"
                    if r > 55
                    else "تحت 50: زخم هابط"
                    if r < 45
                    else "محايد"
                ),
            )
    h, hp = i.macd_hist[k], i.macd_hist[k - 1] if k else np.nan
    if not np.isnan(h) and not np.isnan(hp):
        dv = 1 if h > 0 and h >= hp else -1 if h < 0 and h <= hp else 0
        vote(
            "MACD",
            _f(h, 6),
            dv,
            "هيستوغرام MACD "
            + (
                "موجب ويتزايد"
                if dv > 0
                else "سالب ويتناقص"
                if dv < 0
                else "يضعف: الزخم يتغير"
            ),
        )
    sk, sd = i.stoch_k[k], i.stoch_d[k]
    if not np.isnan(sd):
        if sk > sd and sk < 25:
            vote("Stochastic", _f(sk), 1, "تقاطع صاعد في منطقة التشبع البيعي")
        elif sk < sd and sk > 75:
            vote("Stochastic", _f(sk), -1, "تقاطع هابط في منطقة التشبع الشرائي")
        else:
            vote("Stochastic", _f(sk), 0, f"ستوكاستك {sk:.0f}: لا إشارة")
    pb = i.bb_pct[k]
    if not np.isnan(pb):
        if pb > 1:
            vote(
                "Bollinger",
                _f(pb, 2),
                0 if trending else -1,
                "السعر فوق الحد العلوي لبولينجر",
            )
        elif pb < 0:
            vote(
                "Bollinger",
                _f(pb, 2),
                0 if trending else 1,
                "السعر تحت الحد السفلي لبولينجر",
            )
        else:
            vote("Bollinger", _f(pb, 2), 0, f"داخل النطاق ({pb * 100:.0f}%)")
    cc = i.cci[k]
    if not np.isnan(cc):
        cv = (
            (1 if cc > 100 else -1 if cc < -100 else 0)
            if trending
            else (-1 if cc > 100 else 1 if cc < -100 else 0)
        )
        vote("CCI 20", _f(cc, 0), cv, f"CCI {cc:.0f}")
    if i.engulf[k]:
        vote(
            "نموذج شموع",
            "ابتلاع",
            int(i.engulf[k]),
            "نموذج ابتلاع " + ("شرائي" if i.engulf[k] > 0 else "بيعي"),
        )
    s = int(i.streak[k])
    if abs(s) >= 5:
        vote(
            "تتابع الشموع",
            s,
            -int(np.sign(s)),
            f"{abs(s)} شموع متتالية بنفس اللون: احتمال تصحيح",
        )
    h5, _, _ = _htf(c, 5)
    h15, _, _ = _htf(c, 15)
    for label, arr in (("اتجاه 5 دقائق", h5), ("اتجاه 15 دقيقة", h15)):
        val = arr[k]
        if not np.isnan(val):
            dv = 1 if val > 0.1 else -1 if val < -0.1 else 0
            vote(
                label,
                _f(val, 2),
                dv,
                label + (": صاعد" if dv > 0 else ": هابط" if dv < 0 else ": محايد"),
            )
    total = sum(v["vote"] for v in votes)
    n = max(len(votes), 1)
    score = total / n
    if score >= 0.45:
        label = "شراء قوي"
    elif score >= 0.15:
        label = "شراء"
    elif score <= -0.45:
        label = "بيع قوي"
    elif score <= -0.15:
        label = "بيع"
    else:
        label = "محايد"
    return {
        "score": round(score, 3),
        "label": label,
        "direction": "up" if score > 0.15 else "down" if score < -0.15 else "neutral",
        "votes": votes,
        "readings": {
            "rsi": _f(r),
            "adx": _f(adx),
            "stoch_k": _f(sk),
            "bb_pct": _f(pb, 2),
            "cci": _f(cc, 0),
            "atr": _f(i.atr[k], 6),
            "macd_hist": _f(h, 6),
        },
    }
