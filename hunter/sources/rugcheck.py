"""RugCheck public report (no key). https://api.rugcheck.xyz/swagger/index.html"""

from __future__ import annotations

from typing import Any

from ..net import net, num

BASE = "https://api.rugcheck.xyz/v1"
SRC = "rugcheck"


def parse_report(r: dict[str, Any]) -> dict[str, Any]:
    token = r.get("token") or {}
    markets = r.get("markets") or []
    lp_locked = [num((m.get("lp") or {}).get("lpLockedPct")) for m in markets]
    lp_locked = [x for x in lp_locked if x is not None]
    holders = []
    for h in r.get("topHolders") or []:
        holders.append(
            {
                "address": h.get("owner") or h.get("address"),
                "pct": num(h.get("pct")),
                "insider": bool(h.get("insider")),
            }
        )
    creator_tokens = []
    for ct in r.get("creatorTokens") or []:
        creator_tokens.append(
            {
                "mint": ct.get("mint"),
                "mcap": num(ct.get("marketCap")),
                "created_at": ct.get("createdAt"),
            }
        )
    risks = [
        {
            "name": x.get("name"),
            "level": x.get("level"),
            "description": x.get("description"),
            "value": x.get("value"),
        }
        for x in r.get("risks") or []
    ]
    insiders_pct = (
        sum(h["pct"] or 0 for h in holders if h["insider"]) if holders else None
    )
    return {
        "creator": r.get("creator"),
        "creator_balance": num(r.get("creatorBalance")),
        "mint_authority": token.get("mintAuthority"),
        "freeze_authority": token.get("freezeAuthority"),
        "supply": num(token.get("supply")),
        "decimals": token.get("decimals"),
        "score_normalised": num(r.get("score_normalised")),
        "rugged": r.get("rugged"),
        "total_holders": r.get("totalHolders"),
        "lp_locked_pct": max(lp_locked) if lp_locked else num(r.get("lpLockedPct")),
        "top_holders": holders,
        "insiders_pct": insiders_pct,
        "insider_networks": len(r.get("insiderNetworks") or [])
        if r.get("insiderNetworks") is not None
        else None,
        "graph_insiders": r.get("graphInsidersDetected"),
        "transfer_fee_pct": num((r.get("transferFee") or {}).get("pct")),
        "creator_tokens": creator_tokens,
        "risks": risks,
        "launchpad": (r.get("launchpad") or {}).get("name")
        if isinstance(r.get("launchpad"), dict)
        else None,
    }


async def report(mint: str) -> dict[str, Any]:
    data = await net.get(f"{BASE}/tokens/{mint}/report", source=SRC, ttl=300, retries=1)
    return parse_report(data or {})
