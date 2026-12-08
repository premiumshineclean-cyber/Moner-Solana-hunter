"""HTTP platform: headers, request id, write rate limit, readiness, monitoring, profiles, redaction."""

from __future__ import annotations

import asyncio

from fastapi.testclient import TestClient

from hunter.net import SourceError, redact

from . import fixtures as fx
from .test_engine import offline  # noqa: F401  (pytest fixture)


def _client():
    from hunter.app import app

    return TestClient(app)


def test_security_headers_and_request_id(offline):  # noqa: F811
    c = _client()
    r = c.get("/api/health", headers={"X-Request-ID": "abc123"})
    assert r.headers["x-request-id"] == "abc123"
    assert "default-src 'self'" in r.headers["content-security-policy"]
    assert (
        r.headers["x-frame-options"] == "DENY"
        and r.headers["x-content-type-options"] == "nosniff"
    )
    assert len(c.get("/api/health").headers["x-request-id"]) == 16


def test_write_rate_limit(offline, monkeypatch):  # noqa: F811
    from hunter.app import _middleware

    c = _client()
    c.get("/api/health")  # builds the middleware stack
    mw = _middleware()
    monkeypatch.setattr(mw, "writes_per_min", 3)
    mw._hits.clear()
    codes = [
        c.post("/api/whales", json={"address": "bad"}).status_code for _ in range(4)
    ]
    assert codes == [400, 400, 400, 429]
    assert c.get("/api/whales").status_code == 200  # reads are not limited


def test_ready_overview_and_metrics(offline):  # noqa: F811
    c = _client()
    assert c.get("/api/ready").json() == {"ok": True, "db": "sqlite"}
    ov = c.get("/api/overview").json()
    assert ov["store"] == "sqlite" and "whales" in ov["counts"] and "integrations" in ov
    m = c.get("/metrics").text
    assert "hunter_uptime_seconds" in m and 'hunter_records{kind="whales"} 0' in m


def test_ready_reports_database_down(offline, monkeypatch):  # noqa: F811
    async def broken():
        raise OSError("db down")

    monkeypatch.setattr(offline, "ping", broken)
    r = _client().get("/api/ready")
    assert r.status_code == 503 and r.json()["ok"] is False


def test_profiles_api_and_hunt_with_profile(offline):  # noqa: F811
    c = _client()
    assert c.post("/api/profiles", json={"params": {}}).status_code == 400
    p = c.post(
        "/api/profiles",
        json={
            "name": "loose",
            "params": {
                "min_liq_usd": 1000,
                "min_vol24_usd": 1000,
                "deep_limit": 2,
                "bogus": 1,
            },
        },
    ).json()
    assert p["params"]["deep_limit"] == 2 and "bogus" not in p["params"]
    assert c.get("/api/profiles").json()[0]["name"] == "loose"
    assert c.post("/api/hunt", json={"profile_id": "nope"}).status_code == 404

    from hunter.engine import hunter

    async def go():
        state = await hunter.run_hunt(trigger="test", profile_id=p["id"])
        for _ in range(200):
            if state.done:
                break
            await asyncio.sleep(0.05)
        return state

    state = asyncio.run(go())
    assert state.done and state.error is None
    assert state.profile_id == p["id"] and state.params["deep_limit"] == 2
    h = c.get(f"/api/hunt/{state.id}").json()["hunt"]
    assert h["profile_id"] == p["id"]
    assert c.delete(f"/api/profiles/{p['id']}").json() == {"ok": True}


def test_explicit_params_override_profile(offline):  # noqa: F811
    from hunter.engine import hunter

    async def go():
        await offline.save_profile(
            "d", {"deep_limit": 9, "min_liq_usd": 1}, is_default=True
        )
        params, used = await hunter.resolve_params({"deep_limit": 3}, None)
        return params, used

    params, used = asyncio.run(go())
    assert used and params.deep_limit == 3 and params.min_liq_usd == 1


def test_secrets_never_leak_into_errors():
    url = "https://mainnet.helius-rpc.com/?api-key=SECRET123&x=1"
    assert "SECRET123" not in redact(f"GET {url} failed")
    assert "abc.def" not in redact("Authorization: Bearer abc.def")
    assert "SECRET123" not in str(SourceError("helius", f"HTTP 500 for {url}"))


def test_whale_add_requires_valid_address(offline):  # noqa: F811
    c = _client()
    assert c.post(
        "/api/whales", json={"address": fx.WHALE, "label": "x" * 100}
    ).json() == {"ok": True}
    assert len(c.get("/api/whales").json()["tracked"][0]["label"]) == 40
