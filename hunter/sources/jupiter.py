"""Jupiter Tokens API v2 (free lite endpoint). Docs: https://dev.jup.ag/docs/token-api/v2"""

from __future__ import annotations

from typing import Any

from ..net import net, num

BASE = "https://lite-api.jup.ag/tokens/v2"
SRC = "jupiter"

CATEGORIES = ["toptrending", "toporganicscore", "toptraded"]
INTERVALS = ["5m", "1h", "6h", "24h"]


def parse_token(t: dict[str, Any]) -> dict[str, Any]:
    audit = t.get("audit") or {}
    return {
        "mint": t.get("id"),
        "symbol": t.get("symbol"),
        "name": t.get("name"),
        "icon": t.get("icon"),
        "holders": t.get("holderCount"),
        "organic_score": num(t.get("organicScore")),
        "organic_label": t.get("organicScoreLabel"),
        "verified": t.get("isVerified"),
        "mint_disabled": audit.get("mintAuthorityDisabled"),
        "freeze_disabled": audit.get("freezeAuthorityDisabled"),
        "top_holders_pct": num(audit.get("topHoldersPercentage")),
        "dev_pct": num(audit.get("devBalancePercentage")),
        "dev_migrations": audit.get("devMigrations"),
        "dev": t.get("dev"),
        "launchpad": t.get("launchpad"),
        "mcap": num(t.get("mcap")),
        "liquidity": num(t.get("liquidity")),
        "twitter": t.get("twitter"),
        "telegram": t.get("telegram"),
        "website": t.get("website"),
    }


async def category(cat: str, interval: str, limit: int = 100) -> list[dict[str, Any]]:
    data = await net.get(
        f"{BASE}/{cat}/{interval}", params={"limit": limit}, source=SRC, ttl=120
    )
    return [parse_token(t) for t in data or [] if t.get("id")]


async def recent(limit: int = 100) -> list[dict[str, Any]]:
    data = await net.get(f"{BASE}/recent", params={"limit": limit}, source=SRC, ttl=60)
    return [parse_token(t) for t in data or [] if t.get("id")]


async def lookup(mint: str) -> dict[str, Any] | None:
    data = await net.get(f"{BASE}/search", params={"query": mint}, source=SRC, ttl=60)
    for t in data or []:
        if t.get("id") == mint:
            return parse_token(t)
    return None
