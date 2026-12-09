"""Turn candles into a decision: direction, expiry, tested win probability, and why.

Decision rules (no exceptions):
- a "strong" signal needs the 95% lower bound of its out-of-sample win rate above the
  break-even win rate for the payout, with enough test trades;
- a "moderate" signal needs the shrunk win rate above break-even;
- otherwise the answer is "no trade", and the UI says so.
Closed markets, stale data, high-impact news and extreme volatility block every signal.
"""

from __future__ import annotations

import time
from dataclasses import dataclass

import numpy as np

from ..assets import Asset
from . import features as feat
from .candles import Candles
from .model import (
    ExpiryResult,
    breakeven,
    evaluate,
    expected_value,
    live_predict,
    shrink,
    similar_stats,
    wilson,
)

EXPIRIES = (1, 2, 3, 5, 10, 15, 30)  # minutes; base candles are 1 minute
MAX_BARS = 6000
MIN_BARS = 1500
RETRAIN_SECONDS = 900
STALE_SECONDS = 180

FEATURE_AR = {
    "ret_1": "حركة آخر شمعة",
    "ret_3": "حركة آخر 3 شموع",
    "ret_5": "حركة آخر 5 شموع",
    "ret_15": "حركة آخر 15 شمعة",
    "ema9_21": "تقاطع EMA 9/21",
    "ema21_50": "تقاطع EMA 21/50",
    "close_ema50": "بُعد السعر عن EMA 50",
    "ema21_slope": "ميل EMA 21",
    "rsi": "RSI",
    "rsi_slope": "اتجاه RSI",
    "macd_hist": "هيستوغرام MACD",
    "macd_hist_chg": "تغير MACD",
    "bb_pct": "موقع السعر في بولينجر",
    "bb_width": "اتساع بولينجر",
    "stoch_k": "ستوكاستك",
    "stoch_kd": "تقاطع ستوكاستك",
    "willr": "Williams %R",
    "cci": "CCI",
    "adx_signed": "قوة واتجاه ADX",
    "adx": "قوة الاتجاه ADX",
    "supertrend": "سوبر ترند",
    "streak": "تتابع الشموع",
    "engulfing": "نموذج الابتلاع",
    "body": "جسم الشمعة",
    "upper_wick": "الذيل العلوي",
    "lower_wick": "الذيل السفلي",
    "donchian": "الموقع بين قمة وقاع 20 شمعة",
    "atr_regime": "مستوى التذبذب",
    "htf5_trend": "اتجاه فريم 5 دقائق",
    "htf5_rsi": "RSI فريم 5 دقائق",
    "htf15_trend": "اتجاه فريم 15 دقيقة",
    "htf15_st": "سوبر ترند 15 دقيقة",
    "hour_sin": "وقت اليوم",
    "hour_cos": "وقت اليوم",
    "volume": "حجم التداول",
    "range_rsi": "RSI في سوق عرضي",
    "range_bb": "بولينجر في سوق عرضي",
}

TIER_AR = {"strong": "قوية", "moderate": "متوسطة", "none": "لا صفقة"}


@dataclass
class _Trained:
    at: float
    n_features: int
    results: dict[int, ExpiryResult]


_cache: dict[str, _Trained] = {}


def _tier(
    res: ExpiryResult, payout: float, min_trades: int
) -> tuple[str, float | None, str]:
    """(tier, probability, reason) for one expiry at the current candle."""
    be = breakeven(payout)
    if res.p_now is None:
        return "none", None, res.note or "لا توجد بيانات كافية"
    conf = abs(res.p_now - 0.5)
    sim = res.similar
    prob = (
        shrink(sim.wins, sim.trades)
        if sim.trades >= 15
        else shrink(res.test.wins, res.test.trades)
    )
    if conf < res.threshold or conf == 0:
        return "none", prob, "ثقة النموذج الآن أقل من الحد الذي نجح في الاختبار"
    lo = wilson(res.test.wins, res.test.trades)[0]
    if res.test.trades >= min_trades and lo > be and prob > be:
        return "strong", prob, "الحد الأدنى لنسبة الفوز المختبرة أعلى من نقطة التعادل"
    if (
        res.test.trades >= 15
        and shrink(res.test.wins, res.test.trades) > be + 0.01
        and prob > be
    ):
        return (
            "moderate",
            prob,
            "نسبة الفوز المختبرة أعلى من التعادل لكن العينة لا تكفي للتأكيد",
        )
    return "none", prob, "نسبة الفوز المختبرة لا تتجاوز نقطة التعادل لهذا العائد"


def _expiry_dict(
    res: ExpiryResult, tier: str, prob: float | None, reason: str, payout: float
) -> dict:
    direction = None
    if res.p_now is not None:
        direction = "up" if res.p_now > 0.5 else "down"
    return {
        "minutes": res.minutes,
        "direction": direction,
        "model_p": None if res.p_now is None else round(res.p_now, 4),
        "threshold": res.threshold,
        "probability": None if prob is None else round(prob, 4),
        "tier": tier,
        "tier_ar": TIER_AR[tier],
        "reason": reason,
        "ev": None if prob is None else round(expected_value(prob, payout), 4),
        "test": res.test.to_dict(payout),
        "validation": res.validation.to_dict(payout),
        "similar": res.similar.to_dict(payout),
        "baseline": res.baseline,
        "samples": res.samples,
        "note": res.note,
    }


def _blocked(asset: Asset, status: str, text: str, **extra) -> dict:
    return {
        "asset": asset.to_dict(),
        "status": status,
        "status_text": text,
        "decision": None,
        **extra,
    }


def analyze(
    asset: Asset,
    candles: Candles,
    *,
    payout: float,
    news_event: dict | None = None,
    min_trades: int = 30,
    detail: bool = False,
    now: float | None = None,
) -> dict:
    """Full analysis of one asset. CPU-bound: run it in a worker thread."""
    now = now if now is not None else time.time()
    c = candles.tail(MAX_BARS)
    base = {
        "source": c.source,
        "payout": payout,
        "breakeven": round(breakeven(payout), 4),
    }
    if len(c) == 0:
        return _blocked(asset, "error", "لا توجد بيانات من المصدر", **base)
    last_close = c.last_close_time()
    base.update(
        last_price=float(c.c[-1]),
        last_candle_close=last_close,
        # the signal is for an entry at the next candle open; it expires when that candle closes
        valid_until=last_close + c.interval,
    )
    if now - last_close > STALE_SECONDS:
        return _blocked(asset, "closed", "السوق مغلق الآن أو البيانات متأخرة", **base)
    if len(c) < MIN_BARS:
        return _blocked(asset, "insufficient", f"بيانات قليلة ({len(c)} شمعة)", **base)

    x, ind = feat.build(c)
    tech = feat.technical_summary(c, ind)
    base["technical"] = tech
    if detail:
        k = min(120, len(c))
        base["chart"] = {
            "t": c.t[-k:].tolist(),
            "o": c.o[-k:].tolist(),
            "h": c.h[-k:].tolist(),
            "l": c.l[-k:].tolist(),
            "c": c.c[-k:].tolist(),
            "ema9": np.nan_to_num(ind.ema9[-k:], nan=0).tolist(),
            "ema21": np.nan_to_num(ind.ema21[-k:], nan=0).tolist(),
            "bb_up": np.nan_to_num(ind.bb_up[-k:], nan=0).tolist(),
            "bb_low": np.nan_to_num(ind.bb_low[-k:], nan=0).tolist(),
        }

    cached = _cache.get(asset.id)
    if (
        cached is None
        or now - cached.at > RETRAIN_SECONDS
        or cached.n_features != x.shape[1]
    ):
        results = {m: evaluate(x, c.c, c.t, m, m, feat.FEATURE_NAMES) for m in EXPIRIES}
        cached = _Trained(now, x.shape[1], results)
        _cache[asset.id] = cached
    else:
        for res in cached.results.values():
            live_predict(res, x[-1], feat.FEATURE_NAMES)
            similar_stats(res)
    base["trained_at"] = int(cached.at)

    expiries = []
    for m in EXPIRIES:
        res = cached.results[m]
        tier, prob, reason = _tier(res, payout, min_trades)
        expiries.append(_expiry_dict(res, tier, prob, reason, payout))
    base["expiries"] = expiries

    tested = [e for e in expiries if e["test"]["trades"] >= 15]
    best_tested = max(tested, key=lambda e: e["test"]["ci_low"], default=None)
    base["best_tested_expiry"] = best_tested["minutes"] if best_tested else None

    warnings = []
    regime = x[-1][feat.FEATURE_NAMES.index("atr_regime")]
    if news_event:
        mins = round((news_event["time"] - now) / 60)
        when = f"بعد {mins} دقيقة" if mins > 0 else f"قبل {-mins} دقيقة"
        return {
            "asset": asset.to_dict(),
            "status": "news",
            "status_text": f"خبر قوي ({news_event['currency']}: {news_event['title']}) {when}: لا تداول",
            "decision": None,
            "news": news_event,
            **base,
        }
    if not np.isnan(regime) and regime < -1.2:
        return {
            "asset": asset.to_dict(),
            "status": "volatility",
            "decision": None,
            "status_text": "السوق هادئ جدًا الآن (تذبذب منخفض): الحركات عشوائية",
            **base,
        }
    if not np.isnan(regime) and regime > 1.4:
        return {
            "asset": asset.to_dict(),
            "status": "volatility",
            "decision": None,
            "status_text": "تذبذب حاد غير طبيعي الآن: لا تداول",
            **base,
        }

    order = {"strong": 2, "moderate": 1, "none": 0}
    candidates = [e for e in expiries if e["tier"] != "none"]
    decision = None
    if candidates:
        best = max(candidates, key=lambda e: (order[e["tier"]], e["ev"] or -9))
        res = cached.results[best["minutes"]]
        agrees = tech["direction"] in (best["direction"], "neutral")
        if not agrees:
            warnings.append("المؤشرات الكلاسيكية تعطي اتجاهًا معاكسًا: خفّض حجم الصفقة")
        decision = {
            "direction": best["direction"],
            "direction_ar": "صعود ⬆" if best["direction"] == "up" else "هبوط ⬇",
            "expiry_min": best["minutes"],
            "probability": best["probability"],
            "tier": best["tier"],
            "tier_ar": best["tier_ar"],
            "ev": best["ev"],
            "test": best["test"],
            "baseline": best["baseline"],
            "model_p": best["model_p"],
            "agrees_with_technical": agrees,
            "drivers": [
                {**d, "label": FEATURE_AR.get(d["feature"], d["feature"])}
                for d in res.drivers
            ],
            "hours": {
                str(h): {"wins": w, "trades": n}
                for h, (w, n) in sorted(res.hours.items())
            },
            "entry_price": base["last_price"],
            "entry_time": last_close,
        }
    status_text = (
        f"إشارة {decision['tier_ar']}"
        if decision
        else "لا توجد ميزة مثبتة الآن على أي مدة: انتظر"
    )
    return {
        "asset": asset.to_dict(),
        "status": "ok",
        "status_text": status_text,
        "decision": decision,
        "warnings": warnings,
        **base,
    }


def rank_key(a: dict) -> tuple:
    d = a.get("decision")
    order = {"strong": 2, "moderate": 1}
    if not d:
        return (0, -9.0)
    return (order.get(d["tier"], 0), d["ev"] or -9.0)


def compact(a: dict) -> dict:
    """Row for the all-assets table."""
    d = a.get("decision") or {}
    return {
        "asset": a["asset"],
        "status": a["status"],
        "status_text": a.get("status_text"),
        "direction": d.get("direction"),
        "expiry_min": d.get("expiry_min"),
        "probability": d.get("probability"),
        "tier": d.get("tier", "none"),
        "ev": d.get("ev"),
        "last_price": a.get("last_price"),
        "technical": (a.get("technical") or {}).get("label"),
        "best_tested_expiry": a.get("best_tested_expiry"),
    }
