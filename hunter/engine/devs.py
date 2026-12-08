"""Developer reputation: who launched this token, and what happened to their other launches."""

from __future__ import annotations

import logging
import time
from typing import Any

from ..config import settings
from ..net import SourceError
from ..sources import dexscreener, rugcheck
from ..store import get_store

log = logging.getLogger("hunter.devs")

DEAD_MCAP = 10_000
DEAD_LIQ = 1_000


async def profile(
    creator: str | None,
    current_mint: str,
    rc: dict[str, Any] | None,
    jup: dict[str, Any] | None,
) -> dict[str, Any]:
    """Build a creator profile from RugCheck creator history + live DexScreener prices."""
    if not creator:
        return {}
    store = get_store()
    known = await store.dev(creator) or {}
    others = [
        t
        for t in (rc or {}).get("creator_tokens") or []
        if t.get("mint") and t["mint"] != current_mint
    ]
    others = others[:30]
    live: dict[str, Any] = {}
    if others:
        try:
            live = await dexscreener.tokens([t["mint"] for t in others])
        except SourceError as exc:
            log.debug("dev live prices unavailable: %s", exc)
    successes, dead, best_mcap, best_mint, best_symbol, launches = (
        0,
        0,
        0.0,
        None,
        None,
        [],
    )
    now = time.time()
    for t in others:
        tok = live.get(t["mint"])
        mcap_live = (
            (tok.pair.mcap_usd or tok.pair.fdv_usd) if tok and tok.pair else None
        )
        liq = tok.pair.liquidity_usd if tok and tok.pair else None
        mcap = max(x for x in (mcap_live, t.get("mcap"), 0) if x is not None)
        launches.append(
            {
                "mint": t["mint"],
                "symbol": tok.symbol if tok else None,
                "mcap": mcap or None,
                "liquidity": liq,
            }
        )
        if mcap >= settings.successful_dev_mcap:
            successes += 1
        created_old = True
        if t.get("created_at"):
            try:
                from datetime import datetime

                created_old = (
                    now
                    - datetime.fromisoformat(
                        str(t["created_at"]).replace("Z", "+00:00")
                    ).timestamp()
                    > 3 * 86400
                )
            except ValueError:
                created_old = True
        if created_old and (mcap or 0) < DEAD_MCAP and (liq or 0) < DEAD_LIQ:
            dead += 1
        if mcap > best_mcap:
            best_mcap, best_mint, best_symbol = (
                mcap,
                t["mint"],
                tok.symbol if tok else None,
            )
    migrations = (jup or {}).get("dev_migrations")
    has_history = bool((rc or {}).get("creator_tokens") is not None and rc)
    rec = {
        "address": creator,
        "launches": len(others) + 1 if has_history else None,
        "successes": max(successes, known.get("successes") or 0),
        "dead_launches": dead if has_history else None,
        "migrations": migrations,
        "best_mcap": max(best_mcap, known.get("best_mcap") or 0) or None,
        "best_mint": best_mint or known.get("best_mint"),
        "best_symbol": best_symbol or known.get("best_symbol"),
        "recent_launches": launches[:10],
        "history_source": "rugcheck+dexscreener" if has_history else "unavailable",
    }
    winners = _merge_winners(
        (known.get("data") or {}).get("winners"),
        [x for x in launches if (x["mcap"] or 0) >= settings.successful_dev_mcap],
    )
    data = {
        **(known.get("data") or {}),
        **rec,
        "winners": winners,
        "sources": _sources(known, "rugcheck+dexscreener" if has_history else None),
        "launches": rec["launches"] or 0,
        "rugs": dead,
    }
    await store.upsert_dev(creator, data)
    return rec


def _merge_winners(old: list[dict] | None, new: list[dict]) -> list[dict]:
    """Union by mint, keeping the highest market cap seen, largest first."""
    by_mint: dict[str, dict] = {}
    for w in [*(old or []), *new]:
        if not w.get("mint"):
            continue
        prev = by_mint.get(w["mint"])
        if prev is None or (w.get("mcap") or 0) > (prev.get("mcap") or 0):
            by_mint[w["mint"]] = {"mint": w["mint"], "symbol": w.get("symbol"), "mcap": w.get("mcap")}
    return sorted(by_mint.values(), key=lambda w: -(w["mcap"] or 0))[:25]


def _sources(known: dict, source: str | None) -> list[str]:
    sources = list((known.get("data") or {}).get("sources") or [])
    if source and source not in sources:
        sources.append(source)
    return sources


async def learn_from_winner(mint: str, symbol: str | None, mcap: float) -> None:
    """A token in the universe already crossed the success threshold: remember its creator."""
    try:
        rc = await rugcheck.report(mint)
    except SourceError:
        return
    creator = rc.get("creator")
    if not creator:
        return
    store = get_store()
    known = await store.dev(creator) or {}
    await store.upsert_dev(
        creator,
        {
            **(known.get("data") or {}),
            "winners": _merge_winners(
                (known.get("data") or {}).get("winners"), [{"mint": mint, "symbol": symbol, "mcap": mcap}]
            ),
            "sources": _sources(known, "rugcheck:creator+dexscreener:mcap"),
            "best_mcap": mcap,
            "best_mint": mint,
            "best_symbol": symbol,
            "launches": max(
                known.get("launches") or 0, len(rc.get("creator_tokens") or []) + 1
            ),
            "successes": max(1, known.get("successes") or 0),
            "migrations": known.get("migrations") or 0,
            "rugs": known.get("rugs") or 0,
            "learned_from": mint,
        },
    )
