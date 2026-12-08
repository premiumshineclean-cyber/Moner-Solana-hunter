"""GeckoTerminal public API (no key, ~30 req/min). Docs: https://www.geckoterminal.com/dex-api"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from ..engine.models import Pair
from ..net import net, num

BASE = "https://api.geckoterminal.com/api/v2/networks/solana"
SRC = "geckoterminal"
HEADERS = {"Accept": "application/json;version=20230302"}


def _mint_from_rel(rel: dict | None) -> str | None:
    tid = ((rel or {}).get("data") or {}).get("id") or ""
    return tid.split("_", 1)[1] if tid.startswith("solana_") else None


def parse_pool(item: dict[str, Any]) -> tuple[str | None, Pair]:
    a = item.get("attributes") or {}
    rel = item.get("relationships") or {}
    tx = a.get("transactions") or {}
    created = a.get("pool_created_at")
    created_ms = None
    if created:
        try:
            created_ms = int(
                datetime.fromisoformat(created.replace("Z", "+00:00")).timestamp()
                * 1000
            )
        except ValueError:
            created_ms = None
    periods = {"m5": "m5", "h1": "h1", "h6": "h6", "h24": "h24"}
    pair = Pair(
        address=a.get("address", ""),
        dex=((rel.get("dex") or {}).get("data") or {}).get("id"),
        url=f"https://www.geckoterminal.com/solana/pools/{a.get('address')}",
        price_usd=num(a.get("base_token_price_usd")),
        liquidity_usd=num(a.get("reserve_in_usd")),
        fdv_usd=num(a.get("fdv_usd")),
        mcap_usd=num(a.get("market_cap_usd")),
        created_at_ms=created_ms,
        volume={k: num((a.get("volume_usd") or {}).get(v)) for k, v in periods.items()},
        price_change={
            k: num((a.get("price_change_percentage") or {}).get(v))
            for k, v in periods.items()
        },
        buys={k: (tx.get(v) or {}).get("buys") for k, v in periods.items()},
        sells={k: (tx.get(v) or {}).get("sells") for k, v in periods.items()},
        buyers={k: (tx.get(v) or {}).get("buyers") for k, v in periods.items()},
        sellers={k: (tx.get(v) or {}).get("sellers") for k, v in periods.items()},
        source=SRC,
    )
    return _mint_from_rel(rel.get("base_token")), pair


async def _pools(path: str, pages: int, **params: Any) -> list[tuple[str | None, Pair]]:
    out: list[tuple[str | None, Pair]] = []
    for page in range(1, pages + 1):
        data = await net.get(
            f"{BASE}/{path}",
            params={"page": page, **params},
            headers=HEADERS,
            source=SRC,
            ttl=90,
        )
        items = (data or {}).get("data") or []
        out.extend(parse_pool(i) for i in items)
        if len(items) < 20:
            break
    return out


async def new_pools(pages: int = 10):
    return await _pools("new_pools", pages)


async def trending_pools(pages: int = 5):
    return await _pools("trending_pools", pages, duration="1h")


async def top_volume_pools(pages: int = 10):
    return await _pools("pools", pages, sort="h24_volume_usd_desc")


async def pool(pool_address: str) -> Pair | None:
    data = await net.get(
        f"{BASE}/pools/{pool_address}", headers=HEADERS, source=SRC, ttl=30
    )
    item = (data or {}).get("data")
    return parse_pool(item)[1] if item else None


def parse_trades(data: dict[str, Any]) -> list[dict[str, Any]]:
    trades = []
    for t in (data or {}).get("data") or []:
        a = t.get("attributes") or {}
        trades.append(
            {
                "wallet": a.get("tx_from_address"),
                "kind": a.get("kind"),
                "usd": num(a.get("volume_in_usd")),
                "time": a.get("block_timestamp"),
                "tx": a.get("tx_hash"),
            }
        )
    return trades


async def large_trades(pool_address: str, min_usd: float) -> list[dict[str, Any]]:
    """Last trades on a pool at or above `min_usd` (the provider returns up to 300 recent)."""
    data = await net.get(
        f"{BASE}/pools/{pool_address}/trades",
        params={"trade_volume_in_usd_greater_than": int(min_usd)},
        headers=HEADERS,
        source=SRC,
        ttl=45,
    )
    return parse_trades(data)
