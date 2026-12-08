"""Whale tracking: a user watchlist polled on-chain, plus whales discovered from large trades.

Polling is incremental: each wallet keeps the newest signature already processed, and the next poll
asks only for what came after it (Helius `until`, or RPC getSignaturesForAddress `until`).
"""

from __future__ import annotations

import logging
import time
from typing import Any

from ..net import SourceError
from ..sources import dexscreener, helius, solana_rpc
from ..store import get_store

log = logging.getLogger("hunter.whales")

_BASE58 = set("123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz")


def valid_address(addr: str) -> bool:
    return 32 <= len(addr or "") <= 44 and set(addr) <= _BASE58


async def _activity(
    address: str, limit: int, until: str | None
) -> list[dict[str, Any]]:
    """Helius when a key is set (one call, decoded swaps); public RPC otherwise or when Helius fails."""
    if helius.enabled():
        try:
            return await helius.wallet_swaps(address, limit=limit, until=until)
        except SourceError as exc:
            log.warning(
                "helius failed for %s, falling back to RPC: %s", address[:6], exc
            )
    return await solana_rpc.wallet_activity(address, limit=limit, until=until)


async def poll_watchlist(per_wallet: int = 15) -> list[dict[str, Any]]:
    """Fetch new swaps for every tracked whale. Returns the NEW buy/sell events (to alert on)."""
    store = get_store()
    fresh: list[dict[str, Any]] = []
    for w in await store.wallets(kind="whale"):
        cursor = w.get("last_signature")
        try:
            events = await _activity(w["address"], per_wallet, cursor)
        except SourceError as exc:
            log.warning("wallet %s poll failed: %s", w["address"][:6], exc)
            continue
        swaps = [e for e in events if e["action"] in ("buy", "sell")]
        new = await store.add_wallet_events(w["address"], swaps)
        newest = next((e["signature"] for e in events if e.get("signature")), None)
        stats = {
            **(w.get("stats") or {}),
            "last_poll_swaps": len(swaps),
            "via": events[0]["via"] if events else None,
        }
        await store.wallet_checked(w["address"], stats, last_signature=newest)
        if (
            cursor is not None
        ):  # the first poll only backfills history, it does not alert
            fresh.extend(
                {**e, "wallet": w["address"], "label": w["label"]} for e in new
            )
    if fresh:
        await _price(fresh)
    return fresh


async def _price(events: list[dict[str, Any]]) -> None:
    """USD value from the current DexScreener price; None (never 0) when the price is unknown."""
    mints = sorted({e["mint"] for e in events if e.get("mint")})
    try:
        info = await dexscreener.tokens(mints)
    except SourceError:
        info = {}
    for e in events:
        t = info.get(e.get("mint"))
        e["symbol"] = t.symbol if t else None
        e["price_usd"] = t.pair.price_usd if t and t.pair else None
        e["usd_value"] = (
            abs(e["token_amount"] or 0) * e["price_usd"] if e.get("price_usd") else None
        )
        e["price_source"] = "dexscreener" if e["price_usd"] else None


async def watched_buyers(mint: str, hours: float = 24) -> list[str]:
    """Labels of tracked whales that bought this token within `hours`."""
    store = get_store()
    labels = {
        w["address"]: w["label"] or w["address"][:6]
        for w in await store.wallets(kind="whale")
    }
    out: list[str] = []
    for e in await store.wallet_events(
        limit=200, mint=mint, since=time.time() - hours * 3600
    ):
        label = labels.get(e["wallet"])
        if e.get("action") == "buy" and label and label not in out:
            out.append(label)
    return out


async def record_discovered(
    trades_by_token: dict[str, list[dict[str, Any]]],
    symbols: dict[str, str | None],
    min_usd: float,
) -> int:
    """Remember wallets that made large buys on shortlisted tokens (a leaderboard, not auto-copy)."""
    store = get_store()
    existing = {w["address"]: w for w in await store.wallets()}
    agg: dict[str, dict[str, Any]] = {}
    for mint, trades in trades_by_token.items():
        for t in trades:
            if t["kind"] != "buy" or (t["usd"] or 0) < min_usd or not t.get("wallet"):
                continue
            a = agg.setdefault(t["wallet"], {"usd": 0.0, "tokens": set(), "trades": 0})
            a["usd"] += t["usd"] or 0
            a["trades"] += 1
            a["tokens"].add(symbols.get(mint) or mint[:6])
    for addr, a in agg.items():
        if addr in existing and existing[addr]["kind"] != "discovered":
            continue
        prev = (existing.get(addr) or {}).get("stats") or {}
        tokens = sorted(set(prev.get("tokens", [])) | a["tokens"])[:20]
        if addr not in existing:
            await store.add_wallet(addr, "", "discovered", "geckoterminal:large-trades")
        await store.wallet_checked(
            addr,
            {
                "bought_usd": round(prev.get("bought_usd", 0) + a["usd"], 2),
                "large_buys": prev.get("large_buys", 0) + a["trades"],
                "tokens": tokens,
                "token_count": len(tokens),
                "source": f"geckoterminal trades ≥ ${min_usd:.0f}",
            },
        )
    return len(agg)
