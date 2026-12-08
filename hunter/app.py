"""FastAPI app: JSON API + the web dashboard + background schedulers + Discord bot."""

from __future__ import annotations

import asyncio
import hmac
import logging
import os
import time
from contextlib import asynccontextmanager
from dataclasses import asdict
from typing import Annotated, Any

from fastapi import Body, FastAPI, Header, HTTPException, Query
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from . import notify
from .config import settings
from .discord_bot import start_bot
from .engine import hunter, safety, whales
from .net import net
from .sources import news as news_src
from .store import get_store

log = logging.getLogger("hunter.app")
WEB_DIR = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "web"
)
STARTED = time.time()
_news_status: dict[str, str] = {}


def _check_key(key: str | None) -> None:
    if settings.access_key and not hmac.compare_digest(key or "", settings.access_key):
        raise HTTPException(401, "Access key required (APP_ACCESS_KEY).")


async def refresh_news() -> int:
    global _news_status
    items, status = await news_src.collect_all()
    _news_status = status
    get_store().save_news(items)
    return len(items)


async def _loop(name: str, minutes: float, fn, initial_delay: float = 5) -> None:
    await asyncio.sleep(initial_delay)
    while True:
        try:
            await fn()
        except Exception:
            log.exception("%s loop failed", name)
        await asyncio.sleep(max(60.0, minutes * 60))


async def _auto_hunt() -> None:
    state = await hunter.run_hunt(trigger="auto")
    while not state.done:
        await asyncio.sleep(5)


async def _whale_poll() -> None:
    for e in await whales.poll_watchlist():
        await notify.alert_whale(e)


@asynccontextmanager
async def lifespan(app: FastAPI):
    logging.basicConfig(
        level=settings.log_level,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )
    get_store()
    hunter.on_hunt_finished(notify.alert_hunt)
    tasks = [
        asyncio.create_task(_loop("news", settings.news_interval_min, refresh_news, 2)),
        asyncio.create_task(
            _loop("whales", settings.whale_interval_min, _whale_poll, 20)
        ),
    ]
    if settings.auto_hunt:
        tasks.append(
            asyncio.create_task(
                _loop("hunt", settings.hunt_interval_min, _auto_hunt, 60)
            )
        )
    bot = await start_bot()
    yield
    for t in tasks:
        t.cancel()
    if bot:
        await bot.close()
    await net.close()


app = FastAPI(title="Moner Solana Hunter", version="1.0.0", lifespan=lifespan)


@app.get("/api/health")
async def health() -> dict[str, Any]:
    return {"ok": True, "uptime_s": int(time.time() - STARTED)}


@app.get("/api/status")
async def status() -> dict[str, Any]:
    st = hunter.current()
    return {
        "uptime_s": int(time.time() - STARTED),
        "hunt": asdict(st) if st else None,
        "last_hunts": get_store().hunts(5),
        "news_sources": _news_status,
        "http": net.stats,
        "config": {
            "auto_hunt": settings.auto_hunt,
            "hunt_interval_min": settings.hunt_interval_min,
            "alert_min_score": settings.alert_min_score,
            "rpc": "custom"
            if "mainnet-beta" not in settings.solana_rpc_url
            else "public",
            "discord_bot": bool(settings.discord_token),
            "discord_webhook": bool(settings.discord_webhook_url),
            "telegram": bool(settings.telegram_bot_token),
            "twitter": bool(settings.twitter_bearer),
            "cryptopanic": bool(settings.cryptopanic_key),
            "access_key_required": bool(settings.access_key),
            "defaults": asdict(hunter.HuntParams()),
        },
    }


@app.post("/api/hunt")
async def start_hunt(
    params: Annotated[dict[str, Any] | None, Body()] = None, x_access_key: str | None = Header(None)
):
    _check_key(x_access_key)
    state = await hunter.run_hunt(params, trigger="web")
    return asdict(state)


@app.get("/api/hunt/current")
async def hunt_current():
    st = hunter.current()
    return asdict(st) if st else {"stage": "idle", "done": True}


@app.get("/api/hunt/latest")
async def hunt_latest():
    last = get_store().latest_finished_hunt()
    if not last:
        return {"hunt": None, "results": []}
    return await hunt_results(last["id"])


@app.get("/api/hunt/{hunt_id}")
async def hunt_results(hunt_id: str):
    h = next((x for x in get_store().hunts(200) if x["id"] == hunt_id), None)
    if not h:
        raise HTTPException(404, "hunt not found")
    return {"hunt": h, "results": get_store().hunt_results(hunt_id)}


@app.get("/api/hunts")
async def hunts(limit: int = 20):
    return get_store().hunts(limit)


@app.get("/api/token/{mint}")
async def token(mint: str, fresh: bool = False):
    if not whales.valid_address(mint):
        raise HTTPException(400, "invalid Solana address")
    if not fresh:
        cached = get_store().token(mint)
        if cached and time.time() - cached.get("_stored_at", 0) < 120:
            return cached
    r = await hunter.inspect_token(mint)
    if not r:
        raise HTTPException(404, "no pool or token data found")
    return r


@app.get("/api/news")
async def news(
    q: str | None = None, hours: float = 48, limit: int = Query(200, le=1000)
):
    return {
        "items": get_store().news(limit=limit, query=q, hours=hours),
        "sources": _news_status,
    }


@app.post("/api/news/refresh")
async def news_refresh(x_access_key: str | None = Header(None)):
    _check_key(x_access_key)
    return {"collected": await refresh_news(), "sources": _news_status}


@app.get("/api/whales")
async def whale_list():
    store = get_store()
    ws = store.wallets()
    return {
        "tracked": [w for w in ws if w["kind"] != "discovered"],
        "discovered": sorted(
            [w for w in ws if w["kind"] == "discovered"],
            key=lambda w: -(w["stats"] or {}).get("bought_usd", 0),
        )[:100],
        "events": store.wallet_events(limit=150),
    }


@app.post("/api/whales")
async def whale_add(
    body: Annotated[dict[str, Any], Body()], x_access_key: str | None = Header(None)
):
    _check_key(x_access_key)
    addr = (body.get("address") or "").strip()
    if not whales.valid_address(addr):
        raise HTTPException(400, "invalid Solana address")
    get_store().add_wallet(addr, (body.get("label") or "")[:40], "whale", "web")
    return {"ok": True}


@app.delete("/api/whales/{address}")
async def whale_remove(address: str, x_access_key: str | None = Header(None)):
    _check_key(x_access_key)
    return {"ok": get_store().remove_wallet(address)}


@app.post("/api/whales/poll")
async def whale_poll(x_access_key: str | None = Header(None)):
    _check_key(x_access_key)
    fresh = await whales.poll_watchlist()
    for e in fresh:
        await notify.alert_whale(e)
    return {"new_events": len(fresh)}


@app.get("/api/devs")
async def devs(limit: int = 100):
    return get_store().devs(limit=limit)


@app.get("/api/rules")
async def rules():
    return {
        "rules": [
            {"field": f, "level": lvl, "reason": r} for f, _, lvl, r in safety.RULES
        ],
        "required": safety.REQUIRED,
    }


@app.exception_handler(Exception)
async def unhandled(_, exc: Exception):
    log.exception("unhandled error")
    return JSONResponse(
        {"detail": f"internal error: {type(exc).__name__}"}, status_code=500
    )


@app.get("/")
async def index():
    return FileResponse(os.path.join(WEB_DIR, "index.html"))


app.mount("/static", StaticFiles(directory=WEB_DIR), name="static")
