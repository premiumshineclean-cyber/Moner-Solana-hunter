import asyncio
import json

import httpx
import pytest
from fastapi.testclient import TestClient

from hunter import net as net_mod
from hunter.engine import hunter, safety
from hunter.store import SQLiteStore, set_store

from . import fixtures as fx


def test_safety_rules_match_skill_thresholds():
    ok = {
        "mint_revoked": True,
        "freeze_revoked": True,
        "lp_burned_or_locked": True,
        "top10_pct": 15,
        "max_single_holder_pct": 3,
        "dev_pct": 1,
    }
    assert safety.screen(ok)["verdict"] == "PASSED"
    assert safety.screen({**ok, "top10_pct": 31})["verdict"] == "AVOID"
    assert safety.screen({**ok, "top10_pct": 25})["verdict"] == "CAUTION"
    assert safety.screen({**ok, "mint_revoked": False})["verdict"] == "AVOID"
    assert safety.screen({**ok, "max_single_holder_pct": 10})["verdict"] == "AVOID"
    missing = dict(ok)
    del missing["lp_burned_or_locked"]
    r = safety.screen(missing)
    assert r["verdict"] == "INCOMPLETE" and r["unknown"] == ["lp_burned_or_locked"]


def _router(request: httpx.Request) -> httpx.Response:
    """Fake internet: answers each provider endpoint with its fixture."""
    url = str(request.url)
    host = request.url.host
    if host == "api.dexscreener.com":
        if "/tokens/v1/solana/" in url:
            mints = url.rsplit("/", 1)[1].split(",")
            pairs = [fx.DS_PAIR] if fx.MINT in mints else []
            if fx.MINT2 in mints:
                pairs.append(
                    {
                        **fx.DS_PAIR,
                        "baseToken": {
                            "address": fx.MINT2,
                            "symbol": "OLD",
                            "name": "Old",
                        },
                        "marketCap": 1_800_000,
                        "pairAddress": "Old11111111111111111111111111111111111111111",
                    }
                )
            return httpx.Response(200, json=pairs)
        if "/token-pairs/v1/" in url:
            return httpx.Response(200, json=[fx.DS_PAIR])
        if "/latest/dex/search" in url:
            return httpx.Response(200, json={"pairs": [fx.DS_PAIR]})
        if "token-profiles" in url or "token-boosts" in url:
            return httpx.Response(
                200, json=[{"chainId": "solana", "tokenAddress": fx.MINT}]
            )
    if host == "api.geckoterminal.com":
        if url.split("?")[0].endswith("/trades"):
            return httpx.Response(200, json=fx.GT_TRADES)
        return httpx.Response(200, json={"data": [fx.GT_POOL]})
    if host == "lite-api.jup.ag":
        return httpx.Response(200, json=[fx.JUP_TOKEN])
    if host == "api.rugcheck.xyz":
        return httpx.Response(200, json=fx.RUGCHECK)
    if host == "api.mainnet-beta.solana.com":
        method = json.loads(request.content)["method"]
        return httpx.Response(
            200,
            json={
                "getAccountInfo": fx.RPC_MINT,
                "getTokenLargestAccounts": fx.RPC_LARGEST,
                "getTokenSupply": fx.RPC_SUPPLY,
                "getMultipleAccounts": fx.RPC_MULTI,
            }[method],
        )
    return httpx.Response(404, json={})


@pytest.fixture()
def offline(monkeypatch):
    fake = net_mod.Net(transport=httpx.MockTransport(_router))
    for mod in (
        "hunter.net",
        "hunter.sources.dexscreener",
        "hunter.sources.geckoterminal",
        "hunter.sources.jupiter",
        "hunter.sources.rugcheck",
        "hunter.sources.solana_rpc",
        "hunter.sources.news",
        "hunter.sources.helius",
    ):
        monkeypatch.setattr(f"{mod}.net", fake)
    monkeypatch.setattr("hunter.net.HOST_RPM", {})
    monkeypatch.setattr("hunter.net.DEFAULT_RPM", 100000)
    store = SQLiteStore(":memory:")
    asyncio.run(store.open())
    set_store(store)
    hunter._current = None
    yield store
    asyncio.run(store.close())
    set_store(None)


def test_inspect_token_end_to_end(offline):
    r = asyncio.run(hunter.inspect_token(fx.MINT))
    f = r["facts"]
    assert f["mint_revoked"] is True and r["provenance"]["mint_revoked"] == "solana-rpc"
    assert (
        f["lp_burned_or_locked"] is True
        and r["provenance"]["lp_burned_or_locked"] == "rugcheck"
    )
    # pool vault (30%) is excluded; Holder1 has 3.1% + 0.9% = 4%, Holder2 1.2%
    assert f["max_single_holder_pct"] == 4.0 and f["top10_pct"] == 5.2
    assert r["verdict"] == "PASSED"
    assert r["whales"]["buys"] == 2 and r["whales"]["sells"] == 1
    # creator's earlier token is live at $1.8M → proven dev
    assert r["dev"]["successes"] == 1 and "proven-dev" in r["flags"]
    assert r["score"] >= 70
    assert all(v == "ok" for v in r["checks"].values())


def test_missing_source_is_reported_not_guessed(offline, monkeypatch):
    async def down(_mint):
        raise net_mod.SourceError("rugcheck", "HTTP 503")

    monkeypatch.setattr("hunter.sources.rugcheck.report", down)
    r = asyncio.run(hunter.inspect_token(fx.MINT))
    assert r["checks"]["rugcheck"].startswith("unavailable")
    assert r["facts"]["lp_burned_or_locked"] is None
    assert r["verdict"] == "INCOMPLETE" and "lp_burned_or_locked" in r["unknown"]


def test_full_hunt_and_api(offline):
    async def go():
        state = await hunter.run_hunt(
            {"min_liq_usd": 1000, "min_vol24_usd": 1000, "deep_limit": 5},
            trigger="test",
        )
        for _ in range(200):
            if state.done:
                break
            await asyncio.sleep(0.05)
        return state

    state = asyncio.run(go())
    assert state.error is None and state.done
    assert state.counts["universe"] >= 1 and state.counts["deep_checked"] == 1
    results = asyncio.run(offline.hunt_results(state.id))
    assert results[0]["mint"] == fx.MINT and "_trades" not in results[0]
    assert asyncio.run(offline.devs())[0]["address"] == fx.DEV
    assert any(w["kind"] == "discovered" for w in asyncio.run(offline.wallets()))

    from hunter.app import app

    client = TestClient(app)
    latest = client.get("/api/hunt/latest").json()
    assert latest["results"][0]["symbol"] == "POPCAT"
    assert client.get("/api/devs").json()[0]["successes"] == 1
    assert client.post("/api/whales", json={"address": "bad"}).status_code == 400
    assert client.post(
        "/api/whales", json={"address": fx.WHALE, "label": "w1"}
    ).json() == {"ok": True}
    assert client.get("/api/whales").json()["tracked"][0]["label"] == "w1"
    assert client.get("/api/token/notanaddress").status_code == 400
    assert client.get("/").status_code == 200


def test_access_key_protects_writes(offline, monkeypatch):
    from hunter.app import app
    from hunter.config import settings

    monkeypatch.setattr(settings, "access_key", "s3cret")
    client = TestClient(app)
    assert client.post("/api/whales", json={"address": fx.WHALE}).status_code == 401
    ok = client.post(
        "/api/whales", json={"address": fx.WHALE}, headers={"X-Access-Key": "s3cret"}
    )
    assert ok.status_code == 200
