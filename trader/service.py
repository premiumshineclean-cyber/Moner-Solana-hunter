"""Scans, signal recording, outcome settlement and alerts."""

from __future__ import annotations

import asyncio
import logging
import time
from typing import Any

from hunter.net import SourceError, net

from . import sessions
from .assets import Asset, get_asset, universe
from .config import settings
from .engine import analysis
from .sources import calendar, market
from .tracker import Tracker, outcome

log = logging.getLogger("trader.service")

tracker: Tracker | None = None
_scan_lock = asyncio.Lock()
_scan_cache: dict[str, tuple[float, dict]] = {}
_cpu = asyncio.Semaphore(2)
_fetch = asyncio.Semaphore(6)
last_scan: dict[str, Any] = {}


def init_runtime() -> None:
    """Fresh locks and caches inside the running event loop (called at app startup)."""
    global _scan_lock, _cpu, _fetch
    _scan_lock = asyncio.Lock()
    _cpu = asyncio.Semaphore(2)
    _fetch = asyncio.Semaphore(6)
    _scan_cache.clear()


def set_tracker(t: Tracker | None) -> None:
    global tracker
    tracker = t


async def _analyze(asset: Asset, payout: float, evs: list[dict], detail: bool) -> dict:
    try:
        async with _fetch:
            candles = await market.candles(asset)
    except SourceError as exc:
        return {
            "asset": asset.to_dict(),
            "status": "error",
            "status_text": f"تعذّر جلب البيانات ({exc.source})",
            "decision": None,
        }
    news = calendar.blocking_event(asset, evs, settings.news_block_minutes)
    async with _cpu:
        result = await asyncio.to_thread(
            analysis.analyze,
            asset,
            candles,
            payout=payout,
            news_event=news,
            min_trades=settings.min_trades,
            detail=detail,
        )
    await _record(result, payout)
    return result


async def _record(result: dict, payout: float) -> None:
    d = result.get("decision")
    if not d or tracker is None:
        return
    new = await tracker.record(
        {
            "asset": result["asset"]["id"],
            "expiry_min": d["expiry_min"],
            "direction": d["direction"],
            "tier": d["tier"],
            "probability": d["probability"],
            "payout": payout,
            "entry_time": d["entry_time"],
            "entry_price": d["entry_price"],
        }
    )
    if (
        new
        and d["tier"] == "strong"
        and (d["probability"] or 0) >= settings.alert_min_prob
    ):
        await alert(result)


async def analyze_one(asset_id: str, payout: float | None = None) -> dict | None:
    asset = get_asset(asset_id)
    if asset is None:
        return None
    evs = await calendar.events()
    res = await _analyze(asset, payout or settings.default_payout, evs, detail=True)
    res["upcoming_news"] = _upcoming(evs, asset.currencies)
    return res


def _upcoming(
    evs: list[dict], currencies: tuple[str, ...] | None = None, hours: int = 12
) -> list[dict]:
    now = time.time()
    out = [
        e
        for e in evs
        if e["impact"] in ("High", "Medium")
        and now - 1800 <= e["time"] <= now + hours * 3600
        and (currencies is None or e["currency"] in currencies)
    ]
    return out[:30]


async def scan(
    category: str = "watchlist", payout: float | None = None, force: bool = False
) -> dict:
    payout = payout or settings.default_payout
    key = f"{category}:{payout:.3f}"
    hit = _scan_cache.get(key)
    if hit and not force and time.time() - hit[0] < settings.scan_cache_seconds:
        return hit[1]
    async with (
        _scan_lock
    ):  # one scan at a time; a second click waits for the first result
        hit = _scan_cache.get(key)
        if hit and time.time() - hit[0] < 3:
            return hit[1]
        started = time.time()
        sess = sessions.status()
        assets = universe(category)
        if not sess["forex_open"]:
            # weekend: only crypto has a real market; everything else would be OTC
            assets = [a for a in assets if a.category == "crypto"] or universe("crypto")
        evs, fng = await asyncio.gather(calendar.events(), calendar.fear_greed())
        results = await asyncio.gather(
            *(_analyze(a, payout, evs, False) for a in assets)
        )
        results.sort(key=analysis.rank_key, reverse=True)
        best = results[0] if results and results[0].get("decision") else None
        payload = {
            "generated_at": int(time.time()),
            "took_ms": int((time.time() - started) * 1000),
            "category": category,
            "payout": payout,
            "breakeven": round(analysis.breakeven(payout), 4),
            "best": best,
            "assets": [analysis.compact(r) for r in results],
            "counts": {
                "total": len(results),
                "strong": sum(
                    1
                    for r in results
                    if (r.get("decision") or {}).get("tier") == "strong"
                ),
                "moderate": sum(
                    1
                    for r in results
                    if (r.get("decision") or {}).get("tier") == "moderate"
                ),
                "blocked": sum(1 for r in results if r["status"] != "ok"),
            },
            "sessions": sess,
            "upcoming_news": _upcoming(evs),
            "fear_greed": fng,
        }
        _scan_cache[key] = (time.time(), payload)
        last_scan.update(
            at=payload["generated_at"], category=category, took_ms=payload["took_ms"]
        )
        return payload


async def settle_pending(now: float | None = None) -> int:
    """Settle signals whose expiry has passed with the real closing price."""
    if tracker is None:
        return 0
    now = now if now is not None else time.time()
    pending = await tracker.pending(now - 60)
    settled = 0
    for sig in pending:
        asset = get_asset(sig["asset"])
        if asset is None:
            await tracker.settle(sig["id"], None, "void")
            continue
        try:
            candles = await market.candles(asset, ttl=20, now=now)
        except SourceError:
            continue
        target = sig["expires_at"] - 60  # open time of the candle that closes at expiry
        hits = (candles.t == target).nonzero()[0]
        if len(hits):
            exit_price = float(candles.c[hits[0]])
            await tracker.settle(
                sig["id"],
                exit_price,
                outcome(sig["direction"], sig["entry_price"], exit_price),
            )
            settled += 1
        elif now - sig["expires_at"] > 3600:
            await tracker.settle(sig["id"], None, "void")
    return settled


async def alert(result: dict) -> None:
    d = result["decision"]
    a = result["asset"]
    arrow = "🟢 ⬆ صعود" if d["direction"] == "up" else "🔴 ⬇ هبوط"
    text = (
        f"📈 Moner Trade Bot\n{a['name']} ({a['name_ar']})\n{arrow} · مدة {d['expiry_min']} د\n"
        f"احتمال الفوز المختبر: {d['probability'] * 100:.1f}% · الإشارة {d['tier_ar']}\n"
        f"الاختبار: {d['test']['wins']}/{d['test']['trades']} صفقة"
    )
    if settings.telegram_bot_token and settings.telegram_chat_id:
        try:
            await net.post(
                f"https://api.telegram.org/bot{settings.telegram_bot_token}/sendMessage",
                source="telegram",
                json={"chat_id": settings.telegram_chat_id, "text": text},
            )
        except SourceError:
            # the bot token is part of the URL path: never log the error text
            log.warning("telegram alert failed")
    if settings.discord_webhook_url:
        try:
            await net.post(
                settings.discord_webhook_url,
                source="discord",
                json={"content": text},
                as_text=True,
            )
        except SourceError:
            log.warning("discord alert failed")


def sources_status() -> dict:
    return {
        "providers": market.STATUS,
        "hosts": net.stats,
        "last_scan": last_scan,
        "catalog": [
            {
                "name": "Yahoo Finance",
                "use": "عملات، سلع، مؤشرات، أسهم (شموع دقيقة)",
                "key": False,
            },
            {"name": "Binance", "use": "كريبتو (شموع دقيقة)", "key": False},
            {"name": "OKX", "use": "كريبتو (احتياطي)", "key": False},
            {
                "name": "ForexFactory",
                "use": "التقويم الاقتصادي وأخبار الفائدة والتضخم",
                "key": False,
            },
            {
                "name": "alternative.me",
                "use": "مؤشر الخوف والطمع للكريبتو",
                "key": False,
            },
        ],
    }
