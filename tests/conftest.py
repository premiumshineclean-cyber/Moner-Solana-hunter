"""Shared fixtures. PostgreSQL tests run when TEST_DATABASE_URL points at a disposable database:
its public schema is dropped and rebuilt from migrations/ (so the tests also prove the migrations)."""

from __future__ import annotations

import asyncio
import os
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any

import pytest

from hunter.store import PostgresStore, SQLiteStore, Store

ROOT = Path(__file__).resolve().parent.parent
PG_URL = os.getenv("TEST_DATABASE_URL", "")
_pg_ready = False


def _pg_reset() -> None:
    import psycopg

    with psycopg.connect(PG_URL, autocommit=True) as conn:
        conn.execute("DROP SCHEMA IF EXISTS public CASCADE")
        conn.execute("DROP SCHEMA IF EXISTS atlas_schema_revisions CASCADE")
        conn.execute("CREATE SCHEMA public")
        for f in sorted((ROOT / "migrations").glob("*.sql")):
            conn.execute(f.read_text())


def _pg_truncate() -> None:
    import psycopg

    with psycopg.connect(PG_URL, autocommit=True) as conn:
        conn.execute(
            "TRUNCATE filter_profiles, hunts, results, tokens, wallets, wallet_events, devs, "
            "news, alerts, notifications, kv CASCADE"
        )


@pytest.fixture(params=["sqlite", "postgres"])
def backend(request) -> str:
    global _pg_ready
    if request.param == "postgres":
        if not PG_URL:
            pytest.skip("TEST_DATABASE_URL not set")
        if not _pg_ready:
            _pg_reset()
            _pg_ready = True
        _pg_truncate()
    return request.param


@pytest.fixture()
def with_store(backend) -> Callable[[Callable[[Store], Awaitable[Any]]], Any]:
    """Run an async test body against a freshly opened store of the given backend."""

    def run(body: Callable[[Store], Awaitable[Any]]) -> Any:
        async def go():
            store: Store = (
                PostgresStore(PG_URL, max_size=4)
                if backend == "postgres"
                else SQLiteStore(":memory:")
            )
            await store.open()
            try:
                return await body(store)
            finally:
                await store.close()

        return asyncio.run(go())

    return run
