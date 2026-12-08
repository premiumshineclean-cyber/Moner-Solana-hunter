"""Direct Solana JSON-RPC reads: the authoritative source for authorities and balances."""

from __future__ import annotations

import itertools
from typing import Any

from ..config import settings
from ..net import SourceError, net, num

SRC = "solana-rpc"
_ids = itertools.count(1)

# Program/AMM authorities that hold pool vaults; these are liquidity, not holders.
KNOWN_POOL_AUTHORITIES = {
    "5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1",  # Raydium AMM v4
    "GpMZbSM2GgvTKHJirzeGfMFoaZ8UR2X7F4v8vHTvxFbL",  # Raydium CPMM
    "WLHv2UAZm6z4KyaaELi5pjdbJh6RESMva1Rnn8pJVVh",  # Raydium LaunchLab
    "39azUYFWPz3VHgKCf3VChUwbpURdCHRxjWVowf5jUJjg",  # Pump.fun migration
    "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P",  # Pump.fun program
}
STABLE_OR_SOL = {
    "So11111111111111111111111111111111111111112",
    "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
}


async def rpc(method: str, params: list[Any], ttl: float = 0) -> Any:
    body = {"jsonrpc": "2.0", "id": next(_ids), "method": method, "params": params}
    data = await net.post(settings.solana_rpc_url, json=body, source=SRC, ttl=ttl)
    if "error" in (data or {}):
        raise SourceError(SRC, str(data["error"].get("message", data["error"])))
    return (data or {}).get("result")


async def mint_info(mint: str) -> dict[str, Any]:
    res = await rpc("getAccountInfo", [mint, {"encoding": "jsonParsed"}], ttl=120)
    value = (res or {}).get("value")
    if not value:
        raise SourceError(SRC, "mint account not found")
    parsed = (value.get("data") or {}).get("parsed") or {}
    info = parsed.get("info") or {}
    exts = {e.get("extension"): e.get("state") for e in info.get("extensions") or []}
    fee = (exts.get("transferFeeConfig") or {}).get("newerTransferFee") or {}
    return {
        "mint_authority": info.get("mintAuthority"),
        "freeze_authority": info.get("freezeAuthority"),
        "supply_raw": num(info.get("supply")),
        "decimals": info.get("decimals"),
        "program": value.get("owner"),
        "token2022_transfer_fee_bps": num(fee.get("transferFeeBasisPoints")),
        "permanent_delegate": (exts.get("permanentDelegate") or {}).get("delegate"),
    }


async def largest_holders(mint: str, pool_addresses: list[str]) -> dict[str, Any]:
    """Top-20 token accounts resolved to owners; pool vaults are separated from real holders."""
    res = await rpc("getTokenLargestAccounts", [mint], ttl=120)
    accounts = (res or {}).get("value") or []
    supply_res = await rpc("getTokenSupply", [mint], ttl=120)
    supply = num(((supply_res or {}).get("value") or {}).get("uiAmount"))
    if not accounts or not supply:
        raise SourceError(SRC, "no holder data")
    infos = await rpc(
        "getMultipleAccounts",
        [[a["address"] for a in accounts], {"encoding": "jsonParsed"}],
        ttl=120,
    )
    owners = []
    for acc in (infos or {}).get("value") or []:
        info = (((acc or {}).get("data") or {}).get("parsed") or {}).get("info") or {}
        owners.append(info.get("owner"))
    pools = set(pool_addresses) | KNOWN_POOL_AUTHORITIES
    holders, lp_pct = [], 0.0
    for a, owner in zip(accounts, owners):
        pct = (num(a.get("uiAmount")) or 0) / supply * 100
        if owner in pools or a["address"] in pools:
            lp_pct += pct
            continue
        holders.append({"owner": owner, "account": a["address"], "pct": round(pct, 3)})
    by_owner: dict[str, float] = {}
    for h in holders:
        by_owner[h["owner"] or h["account"]] = (
            by_owner.get(h["owner"] or h["account"], 0) + h["pct"]
        )
    ranked = sorted(by_owner.items(), key=lambda kv: kv[1], reverse=True)
    return {
        "top10_pct": round(sum(p for _, p in ranked[:10]), 2),
        "max_single_pct": round(ranked[0][1], 2) if ranked else 0.0,
        "pool_pct": round(lp_pct, 2),
        "holders": [{"owner": o, "pct": round(p, 3)} for o, p in ranked[:10]],
    }


def parse_wallet_tx(tx: dict[str, Any], wallet: str) -> dict[str, Any] | None:
    """Reduce a jsonParsed transaction to the wallet's net token and SOL change."""
    if not tx or not tx.get("meta") or tx["meta"].get("err"):
        return None
    meta, msg = tx["meta"], tx["transaction"]["message"]
    keys = [
        k["pubkey"] if isinstance(k, dict) else k for k in msg.get("accountKeys", [])
    ]
    sol_delta = None
    if wallet in keys:
        i = keys.index(wallet)
        sol_delta = (meta["postBalances"][i] - meta["preBalances"][i]) / 1e9
        if i == 0:
            sol_delta += meta.get("fee", 0) / 1e9  # fee is a cost, not a trade
    deltas: dict[str, float] = {}

    def add(entries, sign):
        for e in entries or []:
            if e.get("owner") != wallet:
                continue
            amt = num((e.get("uiTokenAmount") or {}).get("uiAmount")) or 0.0
            deltas[e["mint"]] = deltas.get(e["mint"], 0.0) + sign * amt

    add(meta.get("preTokenBalances"), -1)
    add(meta.get("postTokenBalances"), +1)
    deltas = {m: d for m, d in deltas.items() if abs(d) > 1e-9}
    wsol = deltas.pop("So11111111111111111111111111111111111111112", 0.0)
    if sol_delta is not None:
        sol_delta += wsol
    quote_spent = sol_delta or 0.0
    action, mint, amount = "transfer", None, None
    others = {m: d for m, d in deltas.items() if m not in STABLE_OR_SOL}
    stable = sum(d for m, d in deltas.items() if m in STABLE_OR_SOL)
    if others:
        mint, amount = max(others.items(), key=lambda kv: abs(kv[1]))
        if amount > 0 and (quote_spent < -0.001 or stable < 0):
            action = "buy"
        elif amount < 0 and (quote_spent > 0.001 or stable > 0):
            action = "sell"
    return {
        "signature": (tx.get("transaction") or {}).get("signatures", [None])[0],
        "time": tx.get("blockTime"),
        "action": action,
        "mint": mint,
        "token_amount": amount,
        "sol_change": round(sol_delta, 6) if sol_delta is not None else None,
        "stable_change": round(stable, 4) if stable else None,
    }


async def wallet_activity(
    wallet: str, limit: int = 15, until: str | None = None
) -> list[dict[str, Any]]:
    """Parsed recent transactions, newest first; stops at `until` (the last signature already seen)."""
    opts: dict[str, Any] = {"limit": limit}
    if until:
        opts["until"] = until
    sigs = await rpc("getSignaturesForAddress", [wallet, opts], ttl=0 if until else 30)
    out = []
    for s in sigs or []:
        if s.get("err"):
            continue
        tx = await rpc(
            "getTransaction",
            [
                s["signature"],
                {"encoding": "jsonParsed", "maxSupportedTransactionVersion": 0},
            ],
            ttl=3600,
        )
        parsed = parse_wallet_tx(tx, wallet)
        if parsed:
            parsed["via"] = SRC
            out.append(parsed)
    return out
