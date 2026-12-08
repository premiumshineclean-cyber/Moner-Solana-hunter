"""The HUNT: collect thousands of Solana tokens from every source, filter, deep-check, rank.

Stages
  1. universe  – Jupiter, DexScreener, GeckoTerminal lists (typically 1-3k unique mints)
  2. enrich    – live pool data for every mint (DexScreener batch, GeckoTerminal unique wallets)
  3. filter    – hard numeric filters (liquidity, volume, mcap, age, activity)
  4. deep      – RugCheck, on-chain authorities & holders, whale trades, dev history, news
  5. rank      – safety screen + 0-100 score; alerts for the best
"""

from __future__ import annotations

import asyncio
import logging
import math
import time
import uuid
from dataclasses import asdict, dataclass, field
from typing import Any

from ..config import settings
from ..net import SourceError, redact
from ..sources import dexscreener, geckoterminal, jupiter, news, rugcheck, solana_rpc
from ..store import get_store
from . import devs, safety, scoring, whales
from .models import EXCLUDED_MINTS, Token

log = logging.getLogger("hunter.hunt")


@dataclass
class HuntParams:
    min_liq_usd: float = field(default_factory=lambda: settings.min_liq_usd)
    min_vol24_usd: float = field(default_factory=lambda: settings.min_vol24_usd)
    min_mcap_usd: float = field(default_factory=lambda: settings.min_mcap_usd)
    max_mcap_usd: float = field(default_factory=lambda: settings.max_mcap_usd)
    max_age_hours: float = field(default_factory=lambda: settings.max_age_hours)
    min_txns_h1: int = field(default_factory=lambda: settings.min_txns_h1)
    deep_limit: int = field(default_factory=lambda: settings.deep_limit)
    universe_cap: int = field(default_factory=lambda: settings.universe_cap)
    exclude_avoid: bool = False

    @classmethod
    def from_dict(cls, d: dict[str, Any] | None) -> HuntParams:
        p = cls()
        for k, v in (d or {}).items():
            if hasattr(p, k) and v is not None and v != "":
                cur = getattr(p, k)
                try:
                    setattr(
                        p, k, type(cur)(v) if not isinstance(cur, bool) else bool(v)
                    )
                except (TypeError, ValueError):
                    pass
        p.deep_limit = max(1, min(p.deep_limit, 150))
        p.universe_cap = max(100, min(p.universe_cap, 10000))
        return p


@dataclass
class HuntState:
    id: str
    trigger: str
    params: dict[str, Any]
    started: float = field(default_factory=time.time)
    stage: str = "starting"
    progress: float = 0.0
    message: str = ""
    counts: dict[str, int] = field(default_factory=dict)
    sources: dict[str, str] = field(default_factory=dict)
    done: bool = False
    error: str | None = None
    finished: float | None = None
    profile_id: str | None = None

    def set(self, stage: str, progress: float, message: str = "") -> None:
        self.stage, self.progress, self.message = stage, round(progress, 3), message


_current: HuntState | None = None
_lock = asyncio.Lock()
_tasks: set[asyncio.Task] = set()
_listeners: list[Any] = []  # async callables(results, state) — notifier hooks


def on_hunt_finished(cb) -> None:
    _listeners.append(cb)


def current() -> HuntState | None:
    return _current


# ---------------------------------------------------------------- stage 1+2
async def _safe(name: str, coro, state: HuntState):
    try:
        res = await coro
        state.sources[name] = f"ok ({len(res)})"
        return res
    except SourceError as exc:
        state.sources[name] = f"error: {exc}"
    except Exception as exc:  # a broken source must never sink the hunt
        log.exception("source %s crashed", name)
        state.sources[name] = f"error: {type(exc).__name__}"
    return []


async def collect_universe(state: HuntState, cap: int) -> dict[str, Token]:
    toks: dict[str, Token] = {}
    jup_meta: dict[str, dict] = {}
    gt_pairs: dict[str, Any] = {}

    def add(mint: str | None, source: str) -> None:
        if not mint or mint in EXCLUDED_MINTS:
            return
        t = toks.get(mint)
        if t is None:
            if len(toks) >= cap:
                return
            t = toks[mint] = Token(mint=mint)
        t.tag(source)

    jobs: dict[str, Any] = {}
    for cat in jupiter.CATEGORIES:
        for iv in jupiter.INTERVALS:
            jobs[f"jupiter:{cat}:{iv}"] = jupiter.category(cat, iv)
    jobs["jupiter:recent"] = jupiter.recent()
    jobs["dexscreener:profiles"] = dexscreener.latest_profiles()
    jobs["dexscreener:boosts-latest"] = dexscreener.boosted("latest")
    jobs["dexscreener:boosts-top"] = dexscreener.boosted("top")
    for term in dexscreener.SEARCH_TERMS:
        jobs[f"dexscreener:search:{term}"] = dexscreener.search(term)
    jobs["geckoterminal:new"] = geckoterminal.new_pools(10)
    jobs["geckoterminal:trending"] = geckoterminal.trending_pools(3)
    jobs["geckoterminal:top-volume"] = geckoterminal.top_volume_pools(5)

    names = list(jobs)
    state.set("universe", 0.02, f"Querying {len(names)} source feeds…")
    results = await asyncio.gather(*(_safe(n, jobs[n], state) for n in names))
    for name, res in zip(names, results):
        src = name.split(":")[0]
        for item in res:
            if name.startswith("jupiter"):
                add(item["mint"], src)
                jup_meta.setdefault(item["mint"], item)
            elif name.startswith("dexscreener:search"):
                add((item.get("baseToken") or {}).get("address"), src)
            elif name.startswith("dexscreener"):
                add(item, src)
            else:  # geckoterminal (mint, Pair)
                mint, pair = item
                add(mint, src)
                if mint and (
                    mint not in gt_pairs
                    or (pair.liquidity_usd or 0) > (gt_pairs[mint].liquidity_usd or 0)
                ):
                    gt_pairs[mint] = pair
    state.counts["universe"] = len(toks)
    state.set("enrich", 0.25, f"Enriching {len(toks)} tokens with live pool data…")

    mints = list(toks)
    try:
        enriched = await dexscreener.tokens(mints)
        state.sources["dexscreener:enrich"] = f"ok ({len(enriched)})"
    except SourceError as exc:
        enriched = {}
        state.sources["dexscreener:enrich"] = f"error: {exc}"
    for m, t in toks.items():
        e = enriched.get(m)
        if e:
            e.discovered_by = sorted(set(e.discovered_by) | set(t.discovered_by))
            toks[m] = t = e
        gt = gt_pairs.get(m)
        if gt:
            if t.pair is None:
                t.pair = gt
            elif t.pair.address == gt.address:
                t.pair.buyers, t.pair.sellers = gt.buyers, gt.sellers
        meta = jup_meta.get(m)
        if meta:
            t.jupiter = meta
            t.symbol = t.symbol or meta.get("symbol")
            t.name = t.name or meta.get("name")
            t.icon = t.icon or meta.get("icon")
            for k in ("twitter", "telegram", "website"):
                if meta.get(k) and k not in t.links:
                    t.links[k] = meta[k]
    with_pool = {m: t for m, t in toks.items() if t.pair}
    state.counts["with_pool"] = len(with_pool)
    return with_pool


# ---------------------------------------------------------------- stage 3
def prefilter(t: Token, p: HuntParams) -> str | None:
    """Return a rejection reason, or None when the token passes."""
    pr = t.pair
    if pr is None:
        return "no pool"
    if (pr.liquidity_usd or 0) < p.min_liq_usd:
        return "liquidity"
    if (pr.volume.get("h24") or 0) < p.min_vol24_usd:
        return "volume"
    mc = pr.mcap_usd or pr.fdv_usd
    if mc is None or mc < p.min_mcap_usd or mc > p.max_mcap_usd:
        return "market cap"
    age = t.age_hours
    if age is not None and age > p.max_age_hours:
        return "age"
    tx = (pr.buys.get("h1") or 0) + (pr.sells.get("h1") or 0)
    if tx < p.min_txns_h1:
        return "activity"
    ch = pr.price_change.get("h24")
    if ch is not None and ch <= -90:
        return "collapsed"
    return None


def prescore(t: Token) -> float:
    pr = t.pair
    s = math.log10(max(pr.liquidity_usd or 1, 1)) * 2
    b, se = pr.buys.get("h1") or 0, pr.sells.get("h1") or 0
    s += min(3.0, b / max(se, 1))
    v1, v24 = pr.volume.get("h1") or 0, pr.volume.get("h24") or 0
    if v24:
        s += min(4.0, v1 / (v24 / 24))
    s += 0.6 * len(t.discovered_by)
    org = (t.jupiter or {}).get("organic_score")
    if org is not None:
        s += org / 40
    ch = pr.price_change.get("h1") or 0
    if ch > 300:
        s -= 2
    return s


# ---------------------------------------------------------------- stage 4
async def evaluate(
    t: Token, news_items: list[dict[str, Any]] | None = None
) -> dict[str, Any]:
    """Deep-check one token. Every sub-check may fail independently; failures are reported."""
    src_status: dict[str, str] = {}

    async def attempt(name: str, coro):
        try:
            res = await coro
            src_status[name] = "ok"
            return res
        except SourceError as exc:
            src_status[name] = f"unavailable ({exc})"
        except Exception as exc:
            log.exception("check %s failed for %s", name, t.mint)
            src_status[name] = f"unavailable ({type(exc).__name__})"
        return None

    pools = list(t.all_pair_addresses or ([t.pair.address] if t.pair else []))
    rc, mi, hol, wt, jup = await asyncio.gather(
        attempt("rugcheck", rugcheck.report(t.mint)),
        attempt("mint-account", solana_rpc.mint_info(t.mint)),
        attempt("holders", solana_rpc.largest_holders(t.mint, pools)),
        attempt(
            "whale-trades",
            geckoterminal.large_trades(t.pair.address, settings.whale_trade_usd),
        )
        if t.pair
        else asyncio.sleep(0, None),
        attempt("jupiter", jupiter.lookup(t.mint))
        if not t.jupiter
        else asyncio.sleep(0, None),
    )
    if jup:
        t.jupiter = jup
    creator = (rc or {}).get("creator") or (t.jupiter or {}).get("dev")
    dev = await attempt(
        "dev-history", devs.profile(creator, t.mint, rc, t.jupiter)
    ) or ({"address": creator} if creator else {})
    if news_items is None:
        news_items = await get_store().news(limit=2000, hours=24)
    mentions = news.mentions_for(news_items, t.symbol, t.mint)
    ev = {
        "rugcheck": rc,
        "mint": mi,
        "holders": hol,
        "whale_trades": wt,
        "dev": dev,
        "mentions": mentions,
        "watched_buyers": await whales.watched_buyers(t.mint),
    }
    facts = scoring.build_facts(t, ev)
    scr = safety.screen(facts)
    sc = scoring.score(t, ev, facts, scr)
    pr = t.pair
    wt = wt or []
    return {
        "mint": t.mint,
        "symbol": t.symbol,
        "name": t.name,
        "icon": t.icon,
        "score": sc["score"],
        "confidence": sc["confidence"],
        "verdict": scr["verdict"],
        "fails": scr["fails"],
        "warnings": scr["warnings"],
        "unknown": scr["unknown"],
        "notes": scr["notes"],
        "fails_ar": scr["fails_ar"],
        "warnings_ar": scr["warnings_ar"],
        "notes_ar": scr["notes_ar"],
        "parts": sc["parts"],
        "flags": scoring.flags(t, facts, ev),
        "facts": {k: v for k, v in facts.items() if not k.startswith("_")},
        "provenance": facts["_provenance"],
        "pair": asdict(pr) if pr else None,
        "age_hours": t.age_hours,
        "links": t.links,
        "discovered_by": t.discovered_by,
        "jupiter": t.jupiter,
        "dev": dev,
        "holders": (hol or {}).get("holders"),
        "rugcheck_risks": (rc or {}).get("risks"),
        "whales": {
            "buys": sum(1 for x in wt if x["kind"] == "buy"),
            "sells": sum(1 for x in wt if x["kind"] == "sell"),
            "buy_usd": round(sum(x["usd"] or 0 for x in wt if x["kind"] == "buy"), 2),
            "sell_usd": round(sum(x["usd"] or 0 for x in wt if x["kind"] == "sell"), 2),
            "recent": wt[:12],
            "threshold_usd": settings.whale_trade_usd,
        },
        "watched_buyers": ev["watched_buyers"],
        "mentions": mentions,
        "checks": src_status,
        "checked_at": time.time(),
        "explore": {
            "dexscreener": f"https://dexscreener.com/solana/{t.mint}",
            "rugcheck": f"https://rugcheck.xyz/tokens/{t.mint}",
            "solscan": f"https://solscan.io/token/{t.mint}",
            "birdeye": f"https://birdeye.so/token/{t.mint}?chain=solana",
            "gmgn": f"https://gmgn.ai/sol/token/{t.mint}",
            "bubblemaps": f"https://app.bubblemaps.io/sol/token/{t.mint}",
            "jupiter": f"https://jup.ag/tokens/{t.mint}",
        },
        "_trades": wt,
    }


async def inspect_token(mint: str) -> dict[str, Any] | None:
    """Single-token deep check (web lookup, /token command)."""
    t = await dexscreener.token(mint)
    if t is None:
        jup = await jupiter.lookup(mint)
        if not jup:
            return None
        t = Token(
            mint=mint,
            symbol=jup.get("symbol"),
            name=jup.get("name"),
            icon=jup.get("icon"),
            jupiter=jup,
        )
    res = await evaluate(t)
    res.pop("_trades", None)
    await get_store().save_token(res)
    return res


# ---------------------------------------------------------------- run
async def resolve_params(
    params: dict[str, Any] | None, profile_id: str | None
) -> tuple[HuntParams, str | None]:
    """Filters = profile (named, or the default profile) overlaid with explicit params."""
    store = get_store()
    prof = await store.profile(profile_id) if profile_id else await store.default_profile()
    if profile_id and prof is None:
        raise LookupError(f"unknown filter profile {profile_id}")
    merged = {**((prof or {}).get("params") or {}), **(params or {})}
    return HuntParams.from_dict(merged), (prof or {}).get("id")


async def run_hunt(
    params: dict[str, Any] | None = None,
    trigger: str = "manual",
    profile_id: str | None = None,
) -> HuntState:
    """Start a hunt in the background and return its state immediately (one at a time)."""
    global _current
    if _current and not _current.done:
        return _current
    p, used_profile = await resolve_params(params, profile_id)
    state = HuntState(
        id=uuid.uuid4().hex[:12], trigger=trigger, params=asdict(p), profile_id=used_profile
    )
    _current = state
    task = asyncio.create_task(_run(state, p))
    _tasks.add(task)  # keep a reference: the loop holds tasks only weakly
    task.add_done_callback(_tasks.discard)
    return state


async def cancel_running() -> None:
    """Graceful shutdown: stop an in-flight hunt and record it as interrupted."""
    for task in list(_tasks):
        task.cancel()
    if _tasks:
        await asyncio.gather(*_tasks, return_exceptions=True)


async def _run(state: HuntState, p: HuntParams) -> None:
    store = get_store()
    await store.hunt_start(state.id, state.trigger, state.params, state.profile_id)
    async with _lock:
        try:
            universe = await collect_universe(state, p.universe_cap)
            state.set("filter", 0.4, f"Filtering {len(universe)} tokens…")
            rejected: dict[str, int] = {}
            passed = []
            for t in universe.values():
                why = prefilter(t, p)
                if why:
                    rejected[why] = rejected.get(why, 0) + 1
                else:
                    passed.append(t)
            state.counts["passed_filters"] = len(passed)
            state.counts.update({f"rejected_{k}": v for k, v in rejected.items()})
            shortlist = sorted(passed, key=prescore, reverse=True)[: p.deep_limit]
            state.counts["deep_checked"] = len(shortlist)

            winners = sorted(
                (
                    t
                    for t in universe.values()
                    if (t.pair.mcap_usd or 0) >= settings.successful_dev_mcap
                    and t.age_hours is not None
                    and t.age_hours <= 24 * 30
                ),
                key=lambda t: t.pair.mcap_usd or 0,
                reverse=True,
            )
            learned = set(await store.kv_get("learned_winners", []))
            fresh_winners = [t for t in winners if t.mint not in learned][:8]

            news_items = await store.news(limit=3000, hours=24)
            sem = asyncio.Semaphore(4)
            results: list[dict[str, Any]] = []
            done = 0

            async def deep(t: Token):
                nonlocal done
                async with sem:
                    r = await evaluate(t, news_items)
                done += 1
                state.set(
                    "deep",
                    0.45 + 0.5 * done / max(1, len(shortlist)),
                    f"Deep-checked {done}/{len(shortlist)}: {t.symbol or t.mint[:6]}",
                )
                return r

            state.set("deep", 0.45, f"Deep-checking {len(shortlist)} candidates…")
            for w in fresh_winners:
                await devs.learn_from_winner(w.mint, w.symbol, w.pair.mcap_usd or 0)
                learned.add(w.mint)
            await store.kv_set("learned_winners", sorted(learned)[-500:])
            results = await asyncio.gather(*(deep(t) for t in shortlist))

            trades = {r["mint"]: r.pop("_trades") for r in results}
            state.counts["whales_seen"] = await whales.record_discovered(
                trades,
                {r["mint"]: r["symbol"] for r in results},
                settings.whale_trade_usd * 2,
            )
            if p.exclude_avoid:
                results = [r for r in results if r["verdict"] != safety.VERDICT_AVOID]
            order = {
                safety.VERDICT_PASSED: 0,
                safety.VERDICT_CAUTION: 1,
                safety.VERDICT_INCOMPLETE: 2,
                safety.VERDICT_AVOID: 3,
            }
            results.sort(key=lambda r: (-r["score"], order.get(r["verdict"], 9)))
            await store.save_results(state.id, results)
            state.counts["passed_safety"] = sum(
                1 for r in results if r["verdict"] == safety.VERDICT_PASSED
            )
            state.counts["avoid"] = sum(
                1 for r in results if r["verdict"] == safety.VERDICT_AVOID
            )
            state.set(
                "done",
                1.0,
                f"Ranked {len(results)} tokens from {state.counts.get('universe', 0)} scanned.",
            )
            state.done, state.finished = True, time.time()
            await store.hunt_finish(
                state.id, "done", {"counts": state.counts, "sources": state.sources}
            )
            for cb in _listeners:
                try:
                    await cb(results, state)
                except Exception:
                    log.exception("hunt listener failed")
        except asyncio.CancelledError:
            state.error, state.done, state.finished = "interrupted by shutdown", True, time.time()
            state.set("error", state.progress, "Hunt interrupted (server shutting down).")
            await asyncio.shield(
                store.hunt_finish(
                    state.id, "error", {"counts": state.counts, "sources": state.sources},
                    "interrupted by shutdown",
                )
            )
            raise
        except Exception as exc:
            log.exception("hunt %s failed", state.id)
            state.error, state.done, state.finished = redact(str(exc)), True, time.time()
            state.set("error", state.progress, f"Hunt failed: {exc}")
            await store.hunt_finish(
                state.id,
                "error",
                {"counts": state.counts, "sources": state.sources},
                str(exc),
            )
