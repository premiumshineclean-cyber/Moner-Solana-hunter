"""Moner Trade Bot web app (default port 8081): `uvicorn trader.app:app --port 8081`."""

from __future__ import annotations

import asyncio
import hmac
import logging
import os
import time
from collections import deque
from contextlib import asynccontextmanager, suppress

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from hunter.net import net
from hunter.obs import RequestContext, setup_logging

from . import service, sessions
from .assets import ASSETS, CATEGORY_AR, get_asset
from .config import settings
from .engine.model import breakeven
from .sources import calendar
from .tracker import Tracker

log = logging.getLogger("trader.app")
WEB_DIR = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "trader_web"
)
OPEN_PATHS = {"/api/health", "/api/ready"}


async def _loop(name: str, fn, every_s: float, first_delay: float = 5) -> None:
    await asyncio.sleep(first_delay)
    while True:
        try:
            await fn()
        except asyncio.CancelledError:
            raise
        except Exception:  # a failing cycle must not stop the loop
            log.exception("%s loop failed", name)
        await asyncio.sleep(every_s)


@asynccontextmanager
async def lifespan(app: FastAPI):
    setup_logging(settings.log_level, settings.log_format)
    service.init_runtime()
    tracker = Tracker(settings.db_path)
    tracker.open()
    service.set_tracker(tracker)
    if not settings.access_key:
        log.warning("TRADER_ACCESS_KEY is not set: anyone with the URL can use the bot")
    tasks = [asyncio.create_task(_loop("settle", service.settle_pending, 30))]
    if settings.auto_scan_minutes > 0:
        tasks.append(
            asyncio.create_task(
                _loop(
                    "auto-scan",
                    lambda: service.scan("watchlist"),
                    settings.auto_scan_minutes * 60,
                    20,
                )
            )
        )
    try:
        yield
    finally:
        for t in tasks:
            t.cancel()
        for t in tasks:
            with suppress(asyncio.CancelledError):
                await t
        await net.close()
        tracker.close()
        service.set_tracker(None)


app = FastAPI(title="Moner Trade Bot", lifespan=lifespan, docs_url=None, redoc_url=None)
app.add_middleware(RequestContext, writes_per_min=30)

_hits: dict[str, deque] = {}


@app.middleware("http")
async def guard(request: Request, call_next):
    path = request.url.path
    if path.startswith("/api/") and path not in OPEN_PATHS:
        if settings.access_key:
            key = request.headers.get("x-access-key") or ""
            if not hmac.compare_digest(key, settings.access_key):
                return JSONResponse(
                    {"detail": "مفتاح الدخول مطلوب (X-Access-Key)"}, status_code=401
                )
        ip = request.client.host if request.client else "?"
        q = _hits.setdefault(ip, deque())
        now = time.monotonic()
        while q and now - q[0] > 60:
            q.popleft()
        if len(q) >= settings.rate_per_min:
            return JSONResponse(
                {"detail": "طلبات كثيرة، انتظر دقيقة"},
                status_code=429,
                headers={"Retry-After": "60"},
            )
        q.append(now)
        if len(_hits) > 10000:
            _hits.clear()
    return await call_next(request)


def _payout(p: float | None) -> float:
    if p is None:
        return settings.default_payout
    if p > 1.5:  # given as a percentage
        p = p / 100
    if not 0.1 <= p <= 1.5:
        raise HTTPException(400, "العائد يجب أن يكون بين 10% و150%")
    return p


@app.get("/api/health")
async def health():
    return {"ok": True, "service": "moner-trade-bot"}


@app.get("/api/ready")
async def ready():
    if service.tracker is None:
        raise HTTPException(503, "starting")
    await service.tracker.q("SELECT 1")
    return {"ok": True}


@app.get("/api/config")
async def config():
    return {
        "default_payout": settings.default_payout,
        "news_block_minutes": settings.news_block_minutes,
        "auto_scan_minutes": settings.auto_scan_minutes,
        "access_key_required": bool(settings.access_key),
        "categories": CATEGORY_AR,
    }


@app.get("/api/assets")
async def assets():
    return {"assets": [a.to_dict() for a in ASSETS.values()], "categories": CATEGORY_AR}


@app.get("/api/scan")
async def scan(
    category: str = "watchlist", payout: float | None = None, force: bool = False
):
    if category not in ("watchlist", "all", *CATEGORY_AR):
        raise HTTPException(400, "فئة غير معروفة")
    return await service.scan(category, _payout(payout), force)


@app.get("/api/analyze/{asset_id}")
async def analyze(asset_id: str, payout: float | None = None):
    if get_asset(asset_id) is None:
        raise HTTPException(404, "أصل غير معروف")
    return await service.analyze_one(asset_id, _payout(payout))


@app.get("/api/breakeven")
async def breakeven_table():
    return {
        "rows": [
            {"payout": p / 100, "breakeven": round(breakeven(p / 100), 4)}
            for p in range(60, 96, 5)
        ]
    }


@app.get("/api/sessions")
async def get_sessions():
    return sessions.status()


@app.get("/api/calendar")
async def get_calendar():
    evs = await calendar.events()
    now = time.time()
    return {"events": [e for e in evs if e["time"] >= now - 3 * 3600]}


@app.get("/api/stats")
async def stats(days: int = 30):
    since = int(time.time()) - max(1, min(days, 365)) * 86400
    return await service.tracker.stats(since)


@app.get("/api/signals")
async def signals(limit: int = 50):
    return {"signals": await service.tracker.recent(max(1, min(limit, 500)))}


@app.get("/api/sources")
async def sources():
    return service.sources_status()


@app.get("/")
async def index():
    return FileResponse(os.path.join(WEB_DIR, "index.html"))


app.mount("/static", StaticFiles(directory=WEB_DIR), name="static")
