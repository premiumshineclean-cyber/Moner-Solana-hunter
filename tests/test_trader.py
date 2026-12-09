"""Moner Trade Bot: indicators, parsers, model honesty, sessions, tracking and the API (offline)."""

from __future__ import annotations

import asyncio
import time
from datetime import UTC, datetime
from urllib.parse import parse_qs, urlparse

import httpx
import numpy as np
import pytest

from hunter import net as net_mod
from trader import sessions
from trader.assets import ASSETS, get_asset, universe
from trader.engine import analysis, features
from trader.engine import indicators as ind
from trader.engine.candles import Candles, resample
from trader.engine.model import breakeven, expected_value, shrink, wilson
from trader.sources import calendar, market
from trader.tracker import Tracker, outcome


def synthetic(
    n: int = 4000, pattern: float = 0.0, seed: int = 1, end: int | None = None
) -> Candles:
    """1m candles ending at the last closed minute. pattern > 0 makes the next move follow the
    last three moves (a real, learnable edge); pattern = 0 is a pure random walk."""
    rng = np.random.default_rng(seed)
    e = rng.normal(0, 1e-4, n)
    r = np.zeros(n)
    for i in range(3, n):
        r[i] = pattern * (r[i - 1] + r[i - 2] + r[i - 3]) + e[i]
    c = 1.1 * np.exp(np.cumsum(r))
    o = np.r_[c[0], c[:-1]]
    h = np.maximum(o, c) * (1 + np.abs(rng.normal(0, 3e-5, n)))
    lo = np.minimum(o, c) * (1 - np.abs(rng.normal(0, 3e-5, n)))
    end = end if end is not None else int(time.time()) // 60 * 60
    t0 = end - 60 * n
    rows = [(t0 + 60 * i, o[i], h[i], lo[i], c[i], 0.0) for i in range(n)]
    return Candles.from_rows(rows, 60, "synthetic")


# ---------- indicators and features ----------


def test_ema_and_rsi_basics():
    x = np.full(100, 5.0)
    assert np.allclose(ind.ema(x, 10)[9:], 5.0)
    assert np.isnan(ind.ema(x, 10)[:9]).all()
    up = np.arange(1, 60, dtype=float)
    assert ind.rsi(up)[-1] == 100.0
    assert abs(ind.rsi(np.full(60, 3.0))[-1] - 50.0) < 1e-9


def test_atr_adx_supertrend_shapes():
    c = synthetic(500)
    a = ind.atr(c.h, c.l, c.c)
    assert (a[20:] > 0).all()
    adx, _pdi, _mdi = ind.adx(c.h, c.l, c.c)
    assert np.nanmax(adx) <= 100 and np.nanmin(adx) >= 0
    st = ind.supertrend(c.h, c.l, c.c)
    assert set(np.unique(st[~np.isnan(st)])) <= {-1.0, 1.0}


def test_features_have_no_lookahead():
    full = synthetic(1500, seed=3)
    part = full.tail(1500)  # same candles
    cut = Candles(
        part.t[:1200],
        part.o[:1200],
        part.h[:1200],
        part.l[:1200],
        part.c[:1200],
        part.v[:1200],
    )
    x_full, _ = features.build(full)
    x_cut, _ = features.build(cut)
    a, b = x_full[:1200], x_cut
    both = ~np.isnan(a) & ~np.isnan(b)
    assert np.allclose(a[both], b[both]), (
        "a feature changed when future candles were added"
    )
    assert x_full.shape[1] == len(features.FEATURE_NAMES)


def test_resample_keeps_only_complete_buckets():
    c = synthetic(23, end=60 * 1000)  # 23 one-minute candles
    r = resample(c, 5)
    assert all(t % 300 == 0 for t in r.t)
    for k, t in enumerate(r.t):
        sel = (c.t >= t) & (c.t < t + 300)
        assert sel.sum() == 5
        assert r.h[k] == c.h[sel].max() and r.l[k] == c.l[sel].min()
        assert r.o[k] == c.o[sel][0] and r.c[k] == c.c[sel][-1]


def test_drop_open_candle():
    c = synthetic(10, end=6000)
    assert len(c.drop_open(now=c.t[-1] + 30)) == 9
    assert len(c.drop_open(now=c.t[-1] + 60)) == 10


# ---------- parsers ----------


def test_parse_yahoo_skips_missing_prices():
    data = {
        "chart": {
            "result": [
                {
                    "timestamp": [60, 120, 180],
                    "indicators": {
                        "quote": [
                            {
                                "open": [1.1, None, 1.2],
                                "high": [1.2, None, 1.3],
                                "low": [1.0, None, 1.1],
                                "close": [1.15, None, 1.25],
                                "volume": [0, 0, 0],
                            }
                        ]
                    },
                }
            ]
        }
    }
    c = Candles.from_rows(market.parse_yahoo(data), 60, "y")
    assert list(c.t) == [60, 180] and c.c[-1] == 1.25


def test_parse_binance_and_okx():
    kl = [[60000, "1", "2", "0.5", "1.5", "10", 119999, "0", 1, "0", "0", "0"]]
    assert market.parse_binance(kl)[0] == (60, 1.0, 2.0, 0.5, 1.5, 10.0)
    okx = {
        "code": "0",
        "data": [
            ["120000", "1", "2", "0.5", "1.5", "3", "0", "0", "0"],
            ["60000", "1", "2", "0.5", "1.4", "3", "0", "0", "1"],
        ],
    }
    rows = market.parse_okx(okx)
    assert rows == [
        (60, 1.0, 2.0, 0.5, 1.4, 3.0)
    ]  # the unconfirmed (open) candle is dropped


def test_calendar_parse_and_news_block():
    evs = calendar.parse_calendar(
        [
            {
                "title": "CPI m/m",
                "country": "USD",
                "date": "2026-12-09T08:30:00-05:00",
                "impact": "High",
                "forecast": "0.3%",
                "previous": "0.2%",
            },
            {
                "title": "Retail",
                "country": "JPY",
                "date": "2026-12-09T08:30:00-05:00",
                "impact": "Low",
            },
        ]
    )
    at = evs[0]["time"]
    assert evs[0]["impact_ar"] == "قوي"
    assert (
        calendar.blocking_event(get_asset("EURUSD"), evs, 30, now=at - 600)["title"]
        == "CPI m/m"
    )
    assert calendar.blocking_event(get_asset("EURUSD"), evs, 30, now=at - 3600) is None
    assert calendar.blocking_event(get_asset("EURGBP"), evs, 30, now=at) is None


# ---------- statistics and model honesty ----------


def test_breakeven_and_ev():
    assert abs(breakeven(0.8) - 0.5556) < 1e-4
    assert abs(expected_value(breakeven(0.8), 0.8)) < 1e-9
    lo, hi = wilson(60, 100)
    assert 0.50 < lo < 0.6 < hi < 0.7
    assert shrink(0, 0) == 0.5


def test_random_walk_gives_no_strong_signal():
    analysis._cache.clear()
    res = analysis.analyze(get_asset("EURUSD"), synthetic(5000, seed=11), payout=0.8)
    assert res["status"] == "ok"
    assert all(e["tier"] != "strong" for e in res["expiries"])


def test_real_pattern_is_found_and_beats_baseline():
    analysis._cache.clear()
    res = analysis.analyze(
        get_asset("EURUSD"), synthetic(5000, pattern=0.25, seed=2), payout=0.8
    )
    strong = [e for e in res["expiries"] if e["tier"] == "strong"]
    assert strong, "a genuine pattern should produce a strong signal"
    best = res["decision"]
    assert best["test"]["win_rate"] > best["baseline"]["momentum"]
    assert best["test"]["ci_low"] > breakeven(0.8)


def test_stale_data_is_blocked():
    analysis._cache.clear()
    old = synthetic(3000, end=int(time.time()) - 3600)
    res = analysis.analyze(get_asset("EURUSD"), old, payout=0.8)
    assert res["status"] == "closed" and res["decision"] is None


def test_news_blocks_signal():
    analysis._cache.clear()
    ev = {
        "title": "NFP",
        "currency": "USD",
        "time": int(time.time()) + 300,
        "impact": "High",
    }
    res = analysis.analyze(
        get_asset("EURUSD"), synthetic(4000, pattern=0.25), payout=0.8, news_event=ev
    )
    assert res["status"] == "news" and res["decision"] is None


# ---------- sessions, assets, tracker ----------


def test_sessions():
    sat = sessions.status(datetime(2026, 12, 12, 14, 0, tzinfo=UTC))
    assert not sat["forex_open"] and sat["weekend_note"]
    wed = sessions.status(datetime(2026, 12, 9, 14, 0, tzinfo=UTC))
    assert wed["forex_open"] and "لندن" in (wed["overlap"] or "")


def test_assets_catalog():
    assert len(ASSETS) > 60
    assert get_asset("eur/usd").symbol == "EURUSD=X"
    assert all(a.category == "crypto" for a in universe("crypto"))
    assert universe("watchlist")


def test_tracker_record_settle_stats():
    async def go():
        t = Tracker(":memory:")
        t.open()
        sig = {
            "asset": "EURUSD",
            "expiry_min": 3,
            "direction": "up",
            "tier": "strong",
            "probability": 0.6,
            "payout": 0.8,
            "entry_time": 600,
            "entry_price": 1.1,
        }
        assert await t.record(sig)
        assert not await t.record(sig)  # same signal is not counted twice
        (p,) = await t.pending(10_000)
        await t.settle(p["id"], 1.2, outcome("up", 1.1, 1.2))
        s = await t.stats()
        t.close()
        return s

    s = asyncio.run(go())
    assert s["overall"] == {
        "trades": 1,
        "wins": 1,
        "losses": 0,
        "ties": 0,
        "win_rate": 1.0,
        "profit_units": 0.8,
    }
    assert outcome("down", 1.1, 1.1) == "tie"


# ---------- API, fully offline ----------


def _yahoo_json(c: Candles) -> dict:
    return {
        "chart": {
            "result": [
                {
                    "timestamp": c.t.tolist(),
                    "indicators": {
                        "quote": [
                            {
                                "open": c.o.tolist(),
                                "high": c.h.tolist(),
                                "low": c.l.tolist(),
                                "close": c.c.tolist(),
                                "volume": [0] * len(c),
                            }
                        ]
                    },
                }
            ]
        }
    }


_series: dict[tuple, Candles] = {}


def _continuous(symbol: str, n: int) -> Candles:
    """One continuous patterned series per symbol, ending at the last closed minute."""
    end = int(time.time()) // 60 * 60
    key = (symbol, n, end)
    if key not in _series:
        _series[key] = synthetic(n, pattern=0.25, seed=sum(map(ord, symbol)), end=end)
    return _series[key]


def _router(request: httpx.Request) -> httpx.Response:
    url = urlparse(str(request.url))
    q = parse_qs(url.query)
    if "finance.yahoo.com" in url.netloc:
        return httpx.Response(200, json=_yahoo_json(_continuous(url.path, 3000)))
    if "binance" in url.netloc:
        c = _continuous(q["symbol"][0], 5000)
        sel = np.ones(len(c), dtype=bool)
        if "endTime" in q:
            sel = c.t * 1000 <= int(q["endTime"][0])
        idx = np.flatnonzero(sel)[-1000:]
        rows = [
            [
                int(c.t[i]) * 1000,
                str(c.o[i]),
                str(c.h[i]),
                str(c.l[i]),
                str(c.c[i]),
                "5",
                int(c.t[i]) * 1000 + 59999,
            ]
            for i in idx
        ]
        return httpx.Response(200, json=rows)
    if "faireconomy" in url.netloc:
        return httpx.Response(200, json=[])
    if "alternative.me" in url.netloc:
        return httpx.Response(
            200, json={"data": [{"value": "55", "value_classification": "Greed"}]}
        )
    return httpx.Response(404)


@pytest.fixture()
def client(monkeypatch):
    from fastapi.testclient import TestClient

    from trader import app as app_mod
    from trader.config import settings

    fake = net_mod.Net(transport=httpx.MockTransport(_router))
    for mod in (
        "hunter.net",
        "trader.sources.market",
        "trader.sources.calendar",
        "trader.service",
        "trader.app",
    ):
        monkeypatch.setattr(f"{mod}.net", fake)
    monkeypatch.setattr("hunter.net.HOST_RPM", {})
    monkeypatch.setattr("hunter.net.DEFAULT_RPM", 100000)
    monkeypatch.setattr(settings, "db_path", ":memory:")
    monkeypatch.setattr(settings, "auto_scan_minutes", 0)
    monkeypatch.setattr(settings, "access_key", "")
    monkeypatch.setattr(settings, "rate_per_min", 1000)
    analysis._cache.clear()
    calendar._last_good = []
    app_mod._hits.clear()
    with TestClient(app_mod.app) as c:
        yield c


def test_api_scan_and_analyze(client):
    r = client.get("/api/scan", params={"category": "crypto", "payout": 80, "force": 1})
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["breakeven"] == round(1 / 1.8, 4)
    assert d["assets"] and d["counts"]["total"] == len(universe("crypto"))
    assert d["best"] and d["best"]["decision"]["direction"] in ("up", "down")
    assert d["fear_greed"]["value"] == 55

    a = client.get("/api/analyze/BTCUSD", params={"payout": 0.85}).json()
    assert a["chart"]["c"] and len(a["expiries"]) == len(analysis.EXPIRIES)

    signals = client.get("/api/signals").json()["signals"]
    assert signals and signals[0]["status"] == "pending"
    assert client.get("/api/stats").json()["pending"] >= 1


def test_api_validation_and_static(client):
    assert client.get("/api/analyze/NOPE").status_code == 404
    assert client.get("/api/scan", params={"category": "bad"}).status_code == 400
    assert client.get("/api/scan", params={"payout": 500}).status_code == 400
    assert client.get("/api/breakeven").json()["rows"][4]["breakeven"] == round(
        1 / 1.8, 4
    )
    assert "MONER" in client.get("/").text
    assert client.get("/api/sessions").json()["sessions"]


def test_api_access_key(client, monkeypatch):
    from trader.config import settings

    monkeypatch.setattr(settings, "access_key", "s3cret")
    assert client.get("/api/assets").status_code == 401
    assert (
        client.get("/api/assets", headers={"X-Access-Key": "s3cret"}).status_code == 200
    )
    assert client.get("/api/health").status_code == 200
