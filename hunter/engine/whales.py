"""Whale tracking: a user watchlist polled on-chain, plus whales discovered from large trades."""

from __future__ import annotations

import logging
import time
from typing import Any

from ..net import SourceError
from ..sources import dexscreener, solana_rpc
from ..store import get_store

log = logging.getLogger("hunter.whales")

_BASE58 = set("123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz")


def valid_address(addr: str) -> bool:
    return 32 <= len(addr or "") <= 44 and set(addr) <= _BASE58


async def poll_watchlist(per_wallet: int = 10) -> list[dict[str, Any]]:
    """Fetch recent swaps for every tracked wallet. Returns NEW buy/sell events."""
    store = get_store()
    fresh: list[dict[str, Any]] = []
    for w in store.wallets():
        if w["kind"] == "discovered":
            continue
        try:
            events = await solana_rpc.wallet_activity(w["address"], limit=per_wallet)
        except SourceError as exc:
            log.warning("wallet %s poll failed: %s", w["address"][:6], exc)
            continue
        swaps = [e for e in events if e["action"] in ("buy", "sell")]
        new = store.add_wallet_events(w["address"], swaps)
        first_poll = not w.get("last_checked")
        store.wallet_checked(w["address"], {"recent_swaps": len(swaps)})
        if not first_poll:  # the first poll only backfills history, it does not alert
            fresh.extend(
                {**e, "wallet": w["address"], "label": w["label"]} for e in new
            )
    if fresh:
        mints = sorted({e["mint"] for e in fresh if e.get("mint")})
        try:
            info = await dexscreener.tokens(mints)
        except SourceError:
            info = {}
        for e in fresh:
            t = info.get(e.get("mint"))
            e["symbol"] = t.symbol if t else None
            e["price_usd"] = t.pair.price_usd if t and t.pair else None
            e["usd_value"] = (
                abs(e["token_amount"] or 0) * e["price_usd"]
                if e.get("price_usd")
                else None
            )
    return fresh


def watched_buyers(mint: str, hours: float = 24) -> list[str]:
    cutoff = time.time() - hours * 3600
    store = get_store()
    labels = {w["address"]: w["label"] or w["address"][:6] for w in store.wallets()}
    out = []
    for e in store.wallet_events(limit=500):
        if (
            e.get("mint") == mint
            and e.get("action") == "buy"
            and (e.get("time") or 0) >= cutoff
            and e["wallet"] in labels
            and labels[e["wallet"]] not in out
        ):
            out.append(labels[e["wallet"]])
    return out


def record_discovered(
    trades_by_token: dict[str, list[dict[str, Any]]],
    symbols: dict[str, str | None],
    min_usd: float,
) -> None:
    """Remember wallets that made large buys on shortlisted tokens (a leaderboard, not auto-copy)."""
    store = get_store()
    existing = {w["address"]: w for w in store.wallets()}
    agg: dict[str, dict[str, Any]] = {}
    for mint, trades in trades_by_token.items():
        for t in trades:
            if t["kind"] != "buy" or (t["usd"] or 0) < min_usd or not t.get("wallet"):
                continue
            a = agg.setdefault(t["wallet"], {"usd": 0.0, "tokens": set()})
            a["usd"] += t["usd"] or 0
            a["tokens"].add(symbols.get(mint) or mint[:6])
    for addr, a in agg.items():
        if addr in existing and existing[addr]["kind"] != "discovered":
            continue
        prev = (existing.get(addr) or {}).get("stats") or {}
        tokens = sorted(set(prev.get("tokens", [])) | a["tokens"])[:20]
        if addr not in existing:
            store.add_wallet(addr, "", "discovered", "large-trades")
        store.wallet_checked(
            addr,
            {
                "bought_usd": round(prev.get("bought_usd", 0) + a["usd"], 2),
                "tokens": tokens,
                "token_count": len(tokens),
            },
        )
