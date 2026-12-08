"""Store contract: every test runs on SQLite and (with TEST_DATABASE_URL) on PostgreSQL."""

from __future__ import annotations

import re
import time

import pytest

from hunter.store import REQUIRED_TABLES, ROOT_SCHEMA_FILES


def test_profiles_single_default_and_update(with_store):
    async def body(s):
        a = await s.save_profile("fast", {"min_liq_usd": 5000}, is_default=True)
        b = await s.save_profile("strict", {"min_liq_usd": 50000}, is_default=True)
        assert (await s.default_profile())["id"] == b["id"]
        assert [p["is_default"] for p in await s.profiles()] == [True, False]
        again = await s.save_profile(
            "fast", {"min_liq_usd": 7000}
        )  # same name -> same row
        assert again["id"] == a["id"] and again["params"] == {"min_liq_usd": 7000}
        assert await s.delete_profile(a["id"]) and not await s.delete_profile(a["id"])
        assert [p["name"] for p in await s.profiles()] == ["strict"]

    with_store(body)


def test_wallet_events_return_only_new(with_store):
    async def body(s):
        await s.add_wallet("W1", "whale one", "whale", "test")
        ev = [
            {"signature": "s1", "action": "buy", "mint": "M", "time": 1},
            {"signature": "s2", "action": "sell", "mint": "M", "time": 2},
            {"signature": "s3", "action": "transfer", "mint": "M", "time": 3},
        ]
        first = await s.add_wallet_events("W1", ev)
        assert [e["signature"] for e in first] == ["s1", "s2"]
        second = await s.add_wallet_events(
            "W1", [*ev, {"signature": "s4", "action": "buy", "time": 4}]
        )
        assert [e["signature"] for e in second] == ["s4"]
        assert [e["signature"] for e in await s.wallet_events(mint="M")] == ["s2", "s1"]
        await s.wallet_checked("W1", {"n": 1}, last_signature="s4")
        await s.wallet_checked("W1", {"n": 2})  # no new cursor -> keep the old one
        w = (await s.wallets(kind="whale"))[0]
        assert w["last_signature"] == "s4" and w["stats"] == {"n": 2}

    with_store(body)


def test_discovery_never_demotes_a_manual_whale(with_store):
    async def body(s):
        await s.add_wallet("W1", "mine", "whale", "web")
        await s.add_wallet("W1", "", "discovered", "large-trades")
        w = (await s.wallets())[0]
        assert w["kind"] == "whale" and w["label"] == "mine"
        assert await s.remove_wallet("W1") and not await s.remove_wallet("W1")

    with_store(body)


def test_dev_counters_only_grow(with_store):
    async def body(s):
        await s.upsert_dev(
            "D",
            {
                "best_mcap": 2e6,
                "best_mint": "A",
                "launches": 5,
                "successes": 2,
                "rugs": 1,
            },
        )
        await s.upsert_dev(
            "D", {"best_mcap": 1e5, "best_mint": "B", "launches": 1, "successes": 0}
        )
        d = await s.dev("D")
        assert d["best_mcap"] == 2e6 and d["best_mint"] == "A"
        assert (d["launches"], d["successes"], d["rugs"]) == (5, 2, 1)
        row = (await s.devs())[0]
        assert row["success_rate"] == 40.0 and row["rug_rate"] == 20.0

    with_store(body)


def test_news_query_retention_and_dedupe(with_store):
    async def body(s):
        now = time.time()
        items = [
            {
                "id": "n1",
                "source": "coindesk",
                "title": "Solana memes rally",
                "published": now,
            },
            {
                "id": "n2",
                "source": "reddit",
                "title": "BONK news",
                "published": now - 3600,
            },
            {
                "id": "old",
                "source": "rss",
                "title": "ancient",
                "published": now - 30 * 86400,
            },
        ]
        await s.save_news(items)
        await s.save_news(items[:1])
        assert [n["id"] for n in await s.news()] == ["n1", "n2"]
        assert [n["id"] for n in await s.news(query="bonk")] == ["n2"]
        assert [n["id"] for n in await s.news(hours=0.5)] == ["n1"]

    with_store(body)


def test_alert_cooldown_and_notifications(with_store):
    async def body(s):
        assert await s.should_alert("M", 75)
        assert not await s.should_alert("M", 80)
        assert await s.should_alert(
            "M", 86
        )  # +10 over the last alert breaks the cooldown
        n = await s.add_notification("hunt", "POP 80/100", {"mint": "M"})
        assert (await s.notifications())[0]["data"] == {"mint": "M"}
        assert await s.notifications(since=n["time"]) == []

    with_store(body)


def test_hunt_lifecycle_and_interrupted_runs(with_store):
    async def body(s):
        p = await s.save_profile("p", {"deep_limit": 5})
        await s.hunt_start("h1", "test", {"deep_limit": 5}, p["id"])
        await s.save_results(
            "h1", [{"mint": "M", "symbol": "X", "score": 70.5, "verdict": "PASSED"}]
        )
        await s.hunt_finish("h1", "done", {"counts": {"universe": 3}})
        await s.hunt_start("h2", "test", {})
        assert await s.fail_running_hunts("restart") == 1
        assert (await s.hunt("h2"))["status"] == "error"
        assert (await s.latest_finished_hunt())["id"] == "h1"
        assert (await s.hunt_results("h1"))[0]["symbol"] == "X"
        assert (await s.token("M"))["score"] == 70.5
        await s.kv_set("k", ["a", 1])
        assert await s.kv_get("k") == ["a", 1] and await s.kv_get("missing", 7) == 7
        c = await s.counts()
        assert c["hunts"] == 2 and c["tokens"] == 1 and c["profiles"] == 1

    with_store(body)


def test_results_reject_unknown_verdict(with_store):
    async def body(s):
        await s.hunt_start("h", "t", {})
        with pytest.raises(Exception, match=r"(?i)check|constraint"):
            await s.save_results("h", [{"mint": "M", "score": 1, "verdict": "MAYBE"}])
        assert await s.hunt_results("h") == []  # the transaction rolled back as a whole

    with_store(body)


def _tables(sql: str) -> dict[str, set[str]]:
    out: dict[str, set[str]] = {}
    for name, body in re.findall(r'CREATE TABLE (?:IF NOT EXISTS )?"?(\w+)"?\s*\((.*?)\);\s*$', sql, re.DOTALL | re.MULTILINE):
        out[name] = {
            c.lower()
            for c in re.findall(
                r'(?:^|,|\()\s*"?([a-z_]+)"?\s+(?:text|integer|real|double|jsonb|boolean)\b', body, re.IGNORECASE | re.MULTILINE
            )
        }
    return out


def test_sqlite_schema_mirrors_postgres_schema():
    pg = _tables(ROOT_SCHEMA_FILES["postgres"].read_text())
    lite = _tables(ROOT_SCHEMA_FILES["sqlite"].read_text())
    assert set(pg) == set(lite) == set(REQUIRED_TABLES)
    for table in pg:
        assert pg[table] == lite[table], table
