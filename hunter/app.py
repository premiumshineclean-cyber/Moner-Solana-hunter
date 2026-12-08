"""FastAPI app: JSON API + the web dashboard + background schedulers + Discord bot."""

from __future__ import annotations

import asyncio
import hmac
import logging
import os
import time
from collections.abc import Awaitable, Callable
from contextlib import asynccontextmanager
from dataclasses import asdict, dataclass
from typing import Annotated, Any

from fastapi import Body, FastAPI, Header, HTTPException, Query
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles

from . import notify
from .config import settings
from .discord_bot import start_bot
from .engine import hunter, safety, whales
from .net import net, redact
from .obs import RequestContext, setup_logging
from .sources import helius
from .sources import news as news_src
from .store import DB_ERRORS, get_store, init_store

log = logging.getLogger("hunter.app")
WEB_DIR = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "web"
)
VERSION = "2.0.0"
STARTED = time.time()
_news_status: dict[str, str] = {}


@dataclass
class LoopStatus:
    name: str
    interval_min: float
    runs: int = 0
    failures: int = 0
    last_start: float | None = None
    last_ok: float | None = None
    last_error: str | None = None
    next_run: float | None = None


_loops: dict[str, LoopStatus] = {}
_bot: Any = None


def _check_key(key: str | None) -> None:
    if settings.access_key and not hmac.compare_digest(key or "", settings.access_key):
        raise HTTPException(401, "Access key required (APP_ACCESS_KEY).")


async def refresh_news() -> int:
    global _news_status
    items, status = await news_src.collect_all()
    _news_status = status
    return await get_store().save_news(items)


async def _loop(
    name: str, minutes: float, fn: Callable[[], Awaitable[Any]], initial_delay: float
) -> None:
    st = _loops[name] = LoopStatus(name, minutes, next_run=time.time() + initial_delay)
    await asyncio.sleep(initial_delay)
    while True:
        st.last_start = time.time()
        st.runs += 1
        try:
            await fn()
            st.last_ok, st.last_error = time.time(), None
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            st.failures += 1
            st.last_error = redact(f"{type(exc).__name__}: {exc}")[:300]
            log.exception("%s loop failed", name)
        delay = max(60.0, minutes * 60)
        st.next_run = time.time() + delay
        await asyncio.sleep(delay)


async def _auto_hunt() -> None:
    state = await hunter.run_hunt(trigger="auto")
    while not state.done:
        await asyncio.sleep(5)


async def _whale_poll() -> None:
    for e in await whales.poll_watchlist():
        await notify.alert_whale(e)


@asynccontextmanager
async def lifespan(app: FastAPI):
    global _bot
    setup_logging(settings.log_level, settings.log_format)
    store = await init_store()
    stale = await store.fail_running_hunts("interrupted: server restarted")
    if stale:
        log.warning("marked %d interrupted hunt(s) as failed", stale)
    if not settings.access_key:
        log.warning(
            "APP_ACCESS_KEY is not set: anyone with the URL can start hunts and edit the watchlist"
        )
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
    _bot = await start_bot()
    log.info("started", extra={"version": VERSION, "store": store.backend})
    try:
        yield
    finally:
        log.info("shutting down")
        for t in tasks:
            t.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        await hunter.cancel_running()
        if _bot:
            await _bot.close()
        await net.close()
        await store.close()
        log.info("shutdown complete")


app = FastAPI(title="Moner Solana Hunter", version=VERSION, lifespan=lifespan)
app.add_middleware(RequestContext, writes_per_min=settings.write_rate_per_min)


def _middleware() -> RequestContext | None:
    stack = app.middleware_stack
    while stack is not None:
        if isinstance(stack, RequestContext):
            return stack
        stack = getattr(stack, "app", None)
    return None


# ---------------------------------------------------------------- health / monitoring
@app.get("/api/health")
async def health() -> dict[str, Any]:
    """Liveness: the process answers."""
    return {"ok": True, "uptime_s": int(time.time() - STARTED), "version": VERSION}


@app.get("/api/ready")
async def ready():
    """Readiness: the database answers. Railway's deploy health check points here."""
    try:
        ok = await asyncio.wait_for(get_store().ping(), timeout=5)
    except DB_ERRORS as exc:
        return JSONResponse(
            {"ok": False, "db": redact(type(exc).__name__)}, status_code=503
        )
    return {"ok": ok, "db": get_store().backend}


def _source_health() -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for host, s in net.stats.items():
        total = s["ok"] + s["error"]
        out[host] = {**s, "error_rate": round(s["error"] / total, 3) if total else None}
    return out


@app.get("/api/overview")
async def overview() -> dict[str, Any]:
    """Monitoring panel: sources, last hunt, loops, counts, integrations."""
    store = get_store()
    st = hunter.current()
    last = await store.latest_finished_hunt()
    recent = await store.hunts(5)
    return {
        "version": VERSION,
        "uptime_s": int(time.time() - STARTED),
        "store": store.backend,
        "counts": await store.counts(),
        "hunt": asdict(st) if st else None,
        "last_hunt": last,
        "recent_hunts": recent,
        "loops": {k: asdict(v) for k, v in _loops.items()},
        "sources": {
            "http": _source_health(),
            "news": _news_status,
            "last_hunt": (last or {}).get("stats", {}).get("sources", {}),
        },
        "integrations": {
            "rpc": "helius"
            if helius.enabled()
            else (
                "custom" if "mainnet-beta" not in settings.solana_rpc_url else "public"
            ),
            "whale_tracking": "helius" if helius.enabled() else "public-rpc",
            "discord_bot": bool(_bot and _bot.is_ready()) if _bot else False,
            "discord_bot_configured": bool(settings.discord_token),
            "discord_webhook": bool(settings.discord_webhook_url),
            "telegram": bool(settings.telegram_bot_token),
            "twitter": bool(settings.twitter_bearer),
            "cryptopanic": bool(settings.cryptopanic_key),
            "access_key_required": bool(settings.access_key),
        },
        "config": {
            "auto_hunt": settings.auto_hunt,
            "hunt_interval_min": settings.hunt_interval_min,
            "whale_interval_min": settings.whale_interval_min,
            "news_interval_min": settings.news_interval_min,
            "alert_min_score": settings.alert_min_score,
            "defaults": asdict(hunter.HuntParams()),
        },
    }


@app.get("/api/status")
async def status() -> dict[str, Any]:
    """Kept for older clients: the same data as /api/overview."""
    return await overview()


@app.get("/metrics", response_class=PlainTextResponse)
async def metrics() -> str:
    """Prometheus text format."""
    store = get_store()
    lines = [
        "# TYPE hunter_uptime_seconds gauge",
        f"hunter_uptime_seconds {int(time.time() - STARTED)}",
        "# TYPE hunter_source_requests_total counter",
    ]
    for host, s in net.stats.items():
        for result in ("ok", "error"):
            lines.append(
                f'hunter_source_requests_total{{host="{host}",result="{result}"}} {s[result]}'
            )
    lines.append("# TYPE hunter_records gauge")
    for k, v in (await store.counts()).items():
        lines.append(f'hunter_records{{kind="{k}"}} {v}')
    lines.append("# TYPE hunter_loop_failures_total counter")
    for name, st in _loops.items():
        lines.append(f'hunter_loop_failures_total{{loop="{name}"}} {st.failures}')
    mw = _middleware()
    if mw:
        lines += [
            "# TYPE hunter_http_requests_total counter",
            f"hunter_http_requests_total {mw.requests}",
            f"hunter_http_errors_total {mw.errors}",
            f"hunter_http_rate_limited_total {mw.limited}",
        ]
    return "\n".join(lines) + "\n"


# ---------------------------------------------------------------- hunts
@app.post("/api/hunt")
async def start_hunt(
    body: Annotated[dict[str, Any] | None, Body()] = None,
    x_access_key: str | None = Header(None),
):
    """Body: either the filter params directly, or {"params": {...}, "profile_id": "..."}."""
    _check_key(x_access_key)
    body = dict(body or {})
    profile_id = body.pop("profile_id", None)
    params = body.pop("params", None) if "params" in body else body
    try:
        state = await hunter.run_hunt(params, trigger="web", profile_id=profile_id)
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc
    return asdict(state)


@app.get("/api/hunt/current")
async def hunt_current():
    st = hunter.current()
    return asdict(st) if st else {"stage": "idle", "done": True}


@app.get("/api/hunt/latest")
async def hunt_latest():
    last = await get_store().latest_finished_hunt()
    if not last:
        return {"hunt": None, "results": []}
    return {"hunt": last, "results": await get_store().hunt_results(last["id"])}


@app.get("/api/hunt/{hunt_id}")
async def hunt_results(hunt_id: str):
    h = await get_store().hunt(hunt_id)
    if not h:
        raise HTTPException(404, "hunt not found")
    return {"hunt": h, "results": await get_store().hunt_results(hunt_id)}


@app.get("/api/hunts")
async def hunts(limit: int = Query(20, ge=1, le=200)):
    return await get_store().hunts(limit)


# ---------------------------------------------------------------- filter profiles
@app.get("/api/profiles")
async def profiles():
    return await get_store().profiles()


@app.post("/api/profiles")
async def profile_save(
    body: Annotated[dict[str, Any], Body()], x_access_key: str | None = Header(None)
):
    _check_key(x_access_key)
    name = str(body.get("name") or "").strip()[:60]
    if not name:
        raise HTTPException(400, "name is required")
    params = asdict(hunter.HuntParams.from_dict(body.get("params") or {}))
    return await get_store().save_profile(
        name, params, bool(body.get("is_default")), body.get("id") or None
    )


@app.delete("/api/profiles/{profile_id}")
async def profile_delete(profile_id: str, x_access_key: str | None = Header(None)):
    _check_key(x_access_key)
    return {"ok": await get_store().delete_profile(profile_id)}


# ---------------------------------------------------------------- tokens / news
@app.get("/api/token/{mint}")
async def token(mint: str, fresh: bool = False):
    if not whales.valid_address(mint):
        raise HTTPException(400, "invalid Solana address")
    if not fresh:
        cached = await get_store().token(mint)
        if cached and time.time() - cached.get("_stored_at", 0) < 120:
            return cached
    r = await hunter.inspect_token(mint)
    if not r:
        raise HTTPException(404, "no pool or token data found")
    return r


@app.get("/api/news")
async def news(
    q: str | None = Query(None, max_length=80),
    hours: float = Query(48, gt=0, le=168),
    limit: int = Query(200, ge=1, le=1000),
):
    return {
        "items": await get_store().news(limit=limit, query=q, hours=hours),
        "sources": _news_status,
    }


@app.post("/api/news/refresh")
async def news_refresh(x_access_key: str | None = Header(None)):
    _check_key(x_access_key)
    return {"collected": await refresh_news(), "sources": _news_status}


@app.get("/api/notifications")
async def notifications(
    since: float | None = None, limit: int = Query(50, ge=1, le=200)
):
    return await get_store().notifications(limit=limit, since=since)


# ---------------------------------------------------------------- whales / devs
@app.get("/api/whales")
async def whale_list():
    store = get_store()
    tracked = await store.wallets(kind="whale")
    discovered = await store.wallets(kind="discovered")
    return {
        "tracked": tracked,
        "discovered": sorted(
            discovered, key=lambda w: -(w["stats"] or {}).get("bought_usd", 0)
        )[:100],
        "events": await store.wallet_events(limit=150),
        "tracking_via": "helius" if helius.enabled() else "public-rpc",
    }


@app.post("/api/whales")
async def whale_add(
    body: Annotated[dict[str, Any], Body()], x_access_key: str | None = Header(None)
):
    _check_key(x_access_key)
    addr = str(body.get("address") or "").strip()
    if not whales.valid_address(addr):
        raise HTTPException(400, "invalid Solana address")
    await get_store().add_wallet(
        addr, str(body.get("label") or "")[:40], "whale", "web"
    )
    return {"ok": True}


@app.delete("/api/whales/{address}")
async def whale_remove(address: str, x_access_key: str | None = Header(None)):
    _check_key(x_access_key)
    return {"ok": await get_store().remove_wallet(address)}


@app.post("/api/whales/poll")
async def whale_poll(x_access_key: str | None = Header(None)):
    _check_key(x_access_key)
    fresh = await whales.poll_watchlist()
    for e in fresh:
        await notify.alert_whale(e)
    return {"new_events": len(fresh)}


@app.get("/api/devs")
async def devs(
    limit: int = Query(100, ge=1, le=500), min_successes: int = Query(1, ge=0)
):
    return await get_store().devs(min_successes=min_successes, limit=limit)


@app.get("/api/rules")
async def rules():
    return {
        "rules": [
            {"field": f, "level": lvl, "reason": r, "reason_ar": safety.AR.get(r, r)}
            for f, _, lvl, r in safety.RULES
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
