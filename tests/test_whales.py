"""Whale tracking: Helius parsing, incremental polling, first-poll backfill, RPC fallback."""

from __future__ import annotations

import asyncio

from hunter.engine import whales
from hunter.net import SourceError
from hunter.sources import helius

from . import fixtures as fx
from .test_engine import offline  # noqa: F401  (pytest fixture)

W = fx.WHALE
TOKEN = fx.MINT
WSOL = "So11111111111111111111111111111111111111112"


def _swap(sig: str, buy: bool, ts: int = 1_700_000_000) -> dict:
    """An enhanced SWAP transaction as Helius returns it."""
    sol_leg = {"fromUserAccount": W, "toUserAccount": "Pool", "amount": 2_000_000_000}
    tok_leg = {
        "fromUserAccount": "Pool",
        "toUserAccount": W,
        "mint": TOKEN,
        "tokenAmount": 1500.0,
    }
    if not buy:
        sol_leg = {
            "fromUserAccount": "Pool",
            "toUserAccount": W,
            "amount": 2_000_000_000,
        }
        tok_leg = {
            "fromUserAccount": W,
            "toUserAccount": "Pool",
            "mint": TOKEN,
            "tokenAmount": 1500.0,
        }
    return {
        "signature": sig,
        "timestamp": ts,
        "type": "SWAP",
        "source": "JUPITER",
        "nativeTransfers": [
            sol_leg,
            {"fromUserAccount": W, "toUserAccount": "Fee", "amount": 5000},
        ],
        "tokenTransfers": [tok_leg],
    }


def test_parse_enhanced_buy_and_sell():
    b = helius.parse_enhanced_tx(_swap("s1", True), W)
    assert (b["action"], b["mint"], b["token_amount"], b["via"]) == (
        "buy",
        TOKEN,
        1500.0,
        "helius",
    )
    assert b["sol_change"] == -2.000005 and b["dex"] == "JUPITER"
    s = helius.parse_enhanced_tx(_swap("s2", False), W)
    assert s["action"] == "sell" and s["token_amount"] == -1500.0
    wsol = _swap("s3", True)
    wsol["nativeTransfers"] = []
    wsol["tokenTransfers"].append(
        {
            "fromUserAccount": W,
            "toUserAccount": "Pool",
            "mint": WSOL,
            "tokenAmount": 1.5,
        }
    )
    assert (
        helius.parse_enhanced_tx(wsol, W)["action"] == "buy"
    )  # wrapped SOL counts as SOL
    assert helius.parse_enhanced_tx({"transactionError": {"x": 1}}, W) is None


def test_incremental_poll_backfills_then_alerts_only_new(offline, monkeypatch):  # noqa: F811
    monkeypatch.setattr("hunter.config.settings.helius_api_key", "k")
    pages = {
        None: [_swap("s2", False, 2), _swap("s1", True, 1)],
        "s2": [_swap("s3", True, 3)],
    }
    seen: list[str | None] = []

    async def fake_swaps(wallet, limit=20, until=None):
        seen.append(until)
        return [helius.parse_enhanced_tx(t, wallet) for t in pages.get(until, [])]

    monkeypatch.setattr(helius, "wallet_swaps", fake_swaps)

    async def go():
        await offline.add_wallet(W, "big", "whale", "test")
        first = await whales.poll_watchlist()
        second = await whales.poll_watchlist()
        third = await whales.poll_watchlist()
        return first, second, third, await offline.wallets(kind="whale")

    first, second, third, ws = asyncio.run(go())
    assert first == []  # the first poll backfills history without alerting
    assert [e["signature"] for e in second] == ["s3"] and second[0]["label"] == "big"
    assert (
        second[0]["price_usd"] is not None
        and second[0]["price_source"] == "dexscreener"
    )
    assert third == []
    assert seen == [
        None,
        "s2",
        "s3",
    ]  # each poll asks only for what came after the last one
    assert ws[0]["last_signature"] == "s3"


def test_helius_failure_falls_back_to_rpc(offline, monkeypatch):  # noqa: F811
    monkeypatch.setattr("hunter.config.settings.helius_api_key", "k")

    async def down(*a, **k):
        raise SourceError("helius", "HTTP 429")

    called = {}

    async def rpc_activity(wallet, limit=15, until=None):
        called["until"] = until
        return [
            {
                "signature": "r1",
                "action": "buy",
                "mint": TOKEN,
                "token_amount": 5,
                "via": "solana-rpc",
            }
        ]

    monkeypatch.setattr(helius, "wallet_swaps", down)
    monkeypatch.setattr("hunter.sources.solana_rpc.wallet_activity", rpc_activity)

    async def go():
        await offline.add_wallet(W, "", "whale", "test")
        await whales.poll_watchlist()
        return await offline.wallet_events(wallet=W)

    events = asyncio.run(go())
    assert called == {"until": None} and events[0]["via"] == "solana-rpc"


def test_discovered_wallets_are_not_polled_but_ranked(offline):  # noqa: F811
    trades = {
        TOKEN: [
            {"kind": "buy", "usd": 9000, "wallet": "D1"},
            {"kind": "sell", "usd": 9000, "wallet": "D2"},
        ]
    }

    async def go():
        n = await whales.record_discovered(trades, {TOKEN: "POP"}, 6000)
        await whales.record_discovered(trades, {TOKEN: "POP"}, 6000)
        return (
            n,
            await offline.wallets(kind="discovered"),
            await whales.poll_watchlist(),
        )

    n, found, fresh = asyncio.run(go())
    assert n == 1 and [w["address"] for w in found] == ["D1"]
    assert (
        found[0]["stats"]["bought_usd"] == 18000
        and found[0]["stats"]["large_buys"] == 2
    )
    assert fresh == []
