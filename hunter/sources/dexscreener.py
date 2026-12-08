"""DexScreener public API (no key). Docs: https://docs.dexscreener.com/api/reference"""

from __future__ import annotations

from typing import Any

from ..engine.models import Pair, Token, classify_link
from ..net import net, num

BASE = "https://api.dexscreener.com"
SRC = "dexscreener"

# Search terms that surface the bulk of active Solana meme/narrative pairs.
SEARCH_TERMS = [
    "solana",
    "pump",
    "meme",
    "sol",
    "bonk",
    "ai",
    "agent",
    "cat",
    "dog",
    "frog",
    "pepe",
    "trump",
    "inu",
    "moon",
    "baby",
    "elon",
    "doge",
    "wif",
    "chill",
    "based",
]


def _period(d: dict | None, key: str) -> float | None:
    return num((d or {}).get(key))


def parse_pair(p: dict[str, Any]) -> Pair:
    txns = p.get("txns") or {}
    return Pair(
        address=p.get("pairAddress", ""),
        dex=p.get("dexId"),
        url=p.get("url"),
        quote_symbol=(p.get("quoteToken") or {}).get("symbol"),
        price_usd=num(p.get("priceUsd")),
        liquidity_usd=num((p.get("liquidity") or {}).get("usd")),
        fdv_usd=num(p.get("fdv")),
        mcap_usd=num(p.get("marketCap")),
        created_at_ms=int(p["pairCreatedAt"]) if p.get("pairCreatedAt") else None,
        volume={k: _period(p.get("volume"), k) for k in ("m5", "h1", "h6", "h24")},
        price_change={
            k: _period(p.get("priceChange"), k) for k in ("m5", "h1", "h6", "h24")
        },
        buys={k: (txns.get(k) or {}).get("buys") for k in ("m5", "h1", "h6", "h24")},
        sells={k: (txns.get(k) or {}).get("sells") for k in ("m5", "h1", "h6", "h24")},
        source=SRC,
    )


def token_from_pairs(mint: str, pairs: list[dict[str, Any]]) -> Token | None:
    """Pick the deepest Solana pool where `mint` is the base token."""
    own = [
        p
        for p in pairs
        if p.get("chainId") == "solana"
        and (p.get("baseToken") or {}).get("address") == mint
    ]
    if not own:
        return None
    own.sort(
        key=lambda p: num((p.get("liquidity") or {}).get("usd")) or 0, reverse=True
    )
    best = own[0]
    base = best.get("baseToken") or {}
    info = best.get("info") or {}
    tok = Token(
        mint=mint,
        symbol=base.get("symbol"),
        name=base.get("name"),
        icon=info.get("imageUrl"),
    )
    tok.pair = parse_pair(best)
    tok.all_pair_addresses = [p.get("pairAddress") for p in own if p.get("pairAddress")]
    for w in info.get("websites") or []:
        kind = classify_link(w.get("label") or "website", w.get("url"))
        if kind and kind not in tok.links:
            tok.links[kind] = w.get("url")
    for s in info.get("socials") or []:
        kind = classify_link(s.get("type"), s.get("url"))
        if kind and kind not in tok.links:
            tok.links[kind] = s.get("url")
    active = (best.get("boosts") or {}).get("active")
    tok.boosts = num(active)
    tok.tag(SRC)
    return tok


async def latest_profiles() -> list[str]:
    data = await net.get(f"{BASE}/token-profiles/latest/v1", source=SRC, ttl=60)
    return [
        d["tokenAddress"]
        for d in data or []
        if d.get("chainId") == "solana" and d.get("tokenAddress")
    ]


async def boosted(kind: str = "latest") -> list[str]:
    data = await net.get(f"{BASE}/token-boosts/{kind}/v1", source=SRC, ttl=60)
    return [
        d["tokenAddress"]
        for d in data or []
        if d.get("chainId") == "solana" and d.get("tokenAddress")
    ]


async def search(term: str) -> list[dict[str, Any]]:
    data = await net.get(
        f"{BASE}/latest/dex/search", params={"q": term}, source=SRC, ttl=120
    )
    return [p for p in (data or {}).get("pairs") or [] if p.get("chainId") == "solana"]


async def tokens(mints: list[str]) -> dict[str, Token]:
    """Batch lookup (30 mints per call). Returns mint -> Token for mints that have a pool."""
    out: dict[str, Token] = {}
    for i in range(0, len(mints), 30):
        chunk = mints[i : i + 30]
        pairs = await net.get(
            f"{BASE}/tokens/v1/solana/{','.join(chunk)}", source=SRC, ttl=30
        )
        by_mint: dict[str, list[dict]] = {}
        for p in pairs or []:
            by_mint.setdefault((p.get("baseToken") or {}).get("address"), []).append(p)
        for m in chunk:
            t = token_from_pairs(m, by_mint.get(m, []))
            if t:
                out[m] = t
    return out


async def token(mint: str) -> Token | None:
    pairs = await net.get(f"{BASE}/token-pairs/v1/solana/{mint}", source=SRC, ttl=20)
    return token_from_pairs(mint, pairs or [])
