"""Helius Enhanced Transactions: pre-parsed swaps for a wallet (preferred when HELIUS_API_KEY is set).

One call returns decoded swaps with token and SOL transfers, instead of one getTransaction per
signature through plain RPC. Without a key, whale tracking falls back to solana_rpc.wallet_activity.
"""

from __future__ import annotations

from typing import Any

from ..config import settings
from ..net import net, num
from .solana_rpc import STABLE_OR_SOL

SRC = "helius"
API = "https://api.helius.xyz/v0"
WSOL = "So11111111111111111111111111111111111111112"
LAMPORTS = 1e9


def enabled() -> bool:
    return bool(settings.helius_api_key)


def parse_enhanced_tx(tx: dict[str, Any], wallet: str) -> dict[str, Any] | None:
    """Reduce an enhanced transaction to the wallet's net token/SOL change, like parse_wallet_tx."""
    if not tx or tx.get("transactionError"):
        return None
    deltas: dict[str, float] = {}
    for t in tx.get("tokenTransfers") or []:
        amount = num(t.get("tokenAmount")) or 0.0
        mint = t.get("mint")
        if not mint or not amount:
            continue
        if t.get("toUserAccount") == wallet:
            deltas[mint] = deltas.get(mint, 0.0) + amount
        if t.get("fromUserAccount") == wallet:
            deltas[mint] = deltas.get(mint, 0.0) - amount
    sol = 0.0
    for t in tx.get("nativeTransfers") or []:
        lamports = num(t.get("amount")) or 0.0
        if t.get("toUserAccount") == wallet:
            sol += lamports / LAMPORTS
        if t.get("fromUserAccount") == wallet:
            sol -= lamports / LAMPORTS
    sol += deltas.pop(WSOL, 0.0)
    deltas = {m: d for m, d in deltas.items() if abs(d) > 1e-9}
    others = {m: d for m, d in deltas.items() if m not in STABLE_OR_SOL}
    stable = sum(d for m, d in deltas.items() if m in STABLE_OR_SOL)
    action, mint, amount = "transfer", None, None
    if others:
        mint, amount = max(others.items(), key=lambda kv: abs(kv[1]))
        if amount > 0 and (sol < -0.001 or stable < 0):
            action = "buy"
        elif amount < 0 and (sol > 0.001 or stable > 0):
            action = "sell"
    return {
        "signature": tx.get("signature"),
        "time": tx.get("timestamp"),
        "action": action,
        "mint": mint,
        "token_amount": amount,
        "sol_change": round(sol, 6),
        "stable_change": round(stable, 4) if stable else None,
        "dex": tx.get("source"),
        "via": SRC,
    }


async def wallet_swaps(
    wallet: str, limit: int = 20, until: str | None = None
) -> list[dict[str, Any]]:
    """Recent SWAP transactions of a wallet, newest first, stopping at `until` when given."""
    params: dict[str, Any] = {
        "api-key": settings.helius_api_key,
        "type": "SWAP",
        "limit": limit,
    }
    if until:
        params["until"] = until
    txs = await net.get(
        f"{API}/addresses/{wallet}/transactions",
        source=SRC,
        params=params,
        ttl=0 if until else 20,
    )
    out = []
    for tx in txs or []:
        parsed = parse_enhanced_tx(tx, wallet)
        if parsed:
            out.append(parsed)
    return out
