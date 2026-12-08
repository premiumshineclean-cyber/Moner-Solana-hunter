"""Persistence: PostgreSQL in production (schema owned by Atlas), SQLite for local runs and tests.

Both backends run the same SQL. The few dialect differences are written as tokens and translated:
  ?   -> a bound parameter (`%s` on PostgreSQL)
  ?j  -> a JSON parameter (`%s::jsonb` on PostgreSQL, plain text on SQLite)
GREATEST() is native on PostgreSQL and registered as a function on SQLite.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import sqlite3
import threading
import time
import uuid
from pathlib import Path
from typing import Any

from .config import settings

log = logging.getLogger("hunter.store")

SQLITE_SCHEMA = Path(__file__).resolve().parent.parent / "schema" / "sqlite.sql"
ROOT_SCHEMA_FILES = {
    "postgres": SQLITE_SCHEMA.parent / "schema.sql",  # Atlas desired state
    "sqlite": SQLITE_SCHEMA,
}
NEWS_RETENTION_S = 7 * 86400
NOTIFICATION_RETENTION_S = 3 * 86400
DB_ERRORS: tuple[type[BaseException], ...] = (sqlite3.Error, OSError, RuntimeError, TimeoutError)
try:  # psycopg is only needed with DATABASE_URL
    import psycopg

    DB_ERRORS += (psycopg.Error,)
except ImportError:  # pragma: no cover
    pass
REQUIRED_TABLES = (
    "filter_profiles",
    "hunts",
    "results",
    "tokens",
    "wallets",
    "wallet_events",
    "devs",
    "news",
    "alerts",
    "notifications",
    "kv",
)


def _loads(value: Any, default: Any = None) -> Any:
    """jsonb arrives decoded from psycopg; SQLite returns text."""
    if value is None:
        return default
    if isinstance(value, str | bytes):
        return json.loads(value)
    return value


def _dumps(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, default=str)


class Store:
    """Backend-independent queries. Subclasses implement _fetch/_exec/_tx and open/close/ping."""

    backend = "base"

    async def open(self) -> None:  # pragma: no cover - overridden
        raise NotImplementedError

    async def close(self) -> None:  # pragma: no cover - overridden
        raise NotImplementedError

    async def ping(self) -> bool:
        return bool(await self._fetch("SELECT 1 AS ok"))

    async def _fetch(
        self, sql: str, args: tuple = ()
    ) -> list[dict]:  # pragma: no cover
        raise NotImplementedError

    async def _exec(self, sql: str, args: tuple = ()) -> int:  # pragma: no cover
        raise NotImplementedError

    async def _tx(
        self, statements: list[tuple[str, tuple]]
    ) -> list[list[dict]]:  # pragma: no cover
        """Run statements in one transaction; returns each statement's rows."""
        raise NotImplementedError

    # ---- filter profiles ----
    async def profiles(self) -> list[dict]:
        rows = await self._fetch(
            "SELECT * FROM filter_profiles ORDER BY is_default DESC, name"
        )
        return [self._profile(r) for r in rows]

    async def profile(self, profile_id: str) -> dict | None:
        rows = await self._fetch(
            "SELECT * FROM filter_profiles WHERE id=?", (profile_id,)
        )
        return self._profile(rows[0]) if rows else None

    async def default_profile(self) -> dict | None:
        rows = await self._fetch(
            "SELECT * FROM filter_profiles WHERE is_default LIMIT 1"
        )
        return self._profile(rows[0]) if rows else None

    async def save_profile(
        self,
        name: str,
        params: dict,
        is_default: bool = False,
        profile_id: str | None = None,
    ) -> dict:
        """Create or update a profile by id (or by name when no id). Returns the stored row."""
        now = time.time()
        if profile_id is None:
            existing = await self._fetch(
                "SELECT id FROM filter_profiles WHERE name=?", (name,)
            )
            profile_id = existing[0]["id"] if existing else uuid.uuid4().hex[:12]
        stmts: list[tuple[str, tuple]] = []
        if is_default:
            stmts.append(
                (
                    "UPDATE filter_profiles SET is_default=? WHERE id<>?",
                    (False, profile_id),
                )
            )
        stmts.append(
            (
                """INSERT INTO filter_profiles(id, name, params, is_default, created, updated)
               VALUES (?,?,?j,?,?,?)
               ON CONFLICT(id) DO UPDATE SET name=excluded.name, params=excluded.params,
               is_default=excluded.is_default, updated=excluded.updated""",
                (profile_id, name, _dumps(params), bool(is_default), now, now),
            )
        )
        await self._tx(stmts)
        stored = await self.profile(profile_id)
        assert stored is not None
        return stored

    async def delete_profile(self, profile_id: str) -> bool:
        return (
            await self._exec("DELETE FROM filter_profiles WHERE id=?", (profile_id,))
            > 0
        )

    @staticmethod
    def _profile(r: dict) -> dict:
        return {
            **r,
            "params": _loads(r["params"], {}),
            "is_default": bool(r["is_default"]),
        }

    # ---- hunts ----
    async def hunt_start(
        self, hunt_id: str, trigger: str, params: dict, profile_id: str | None = None
    ) -> None:
        await self._exec(
            "INSERT INTO hunts(id, started, status, trigger, profile_id, params) VALUES (?,?,?,?,?,?j)",
            (hunt_id, time.time(), "running", trigger, profile_id, _dumps(params)),
        )

    async def hunt_finish(
        self, hunt_id: str, status: str, stats: dict, error: str | None = None
    ) -> None:
        await self._exec(
            "UPDATE hunts SET finished=?, status=?, stats=?j, error=? WHERE id=?",
            (time.time(), status, _dumps(stats), error, hunt_id),
        )

    async def fail_running_hunts(self, reason: str) -> int:
        """Hunts left 'running' by a crash or redeploy can never finish: mark them failed."""
        return await self._exec(
            "UPDATE hunts SET status='error', finished=?, error=? WHERE status='running'",
            (time.time(), reason),
        )

    async def save_results(self, hunt_id: str, results: list[dict]) -> None:
        stmts = [
            (
                """INSERT INTO results(hunt_id, mint, rank, score, verdict, data) VALUES (?,?,?,?,?,?j)
                   ON CONFLICT(hunt_id, mint) DO UPDATE SET rank=excluded.rank, score=excluded.score,
                   verdict=excluded.verdict, data=excluded.data""",
                (hunt_id, r["mint"], i + 1, r["score"], r["verdict"], _dumps(r)),
            )
            for i, r in enumerate(results)
        ]
        stmts += [self._token_upsert(r) for r in results]
        await self._tx(stmts)

    async def hunts(self, limit: int = 20) -> list[dict]:
        rows = await self._fetch(
            "SELECT * FROM hunts ORDER BY started DESC LIMIT ?", (limit,)
        )
        return [self._hunt(r) for r in rows]

    async def hunt(self, hunt_id: str) -> dict | None:
        rows = await self._fetch("SELECT * FROM hunts WHERE id=?", (hunt_id,))
        return self._hunt(rows[0]) if rows else None

    @staticmethod
    def _hunt(r: dict) -> dict:
        return {**r, "params": _loads(r["params"], {}), "stats": _loads(r["stats"], {})}

    async def hunt_results(self, hunt_id: str) -> list[dict]:
        rows = await self._fetch(
            "SELECT data FROM results WHERE hunt_id=? ORDER BY rank", (hunt_id,)
        )
        return [_loads(r["data"]) for r in rows]

    async def latest_finished_hunt(self) -> dict | None:
        rows = await self._fetch(
            "SELECT * FROM hunts WHERE status='done' ORDER BY finished DESC LIMIT 1"
        )
        return self._hunt(rows[0]) if rows else None

    # ---- tokens ----
    @staticmethod
    def _token_upsert(r: dict) -> tuple[str, tuple]:
        now = time.time()
        return (
            """INSERT INTO tokens(mint, symbol, first_seen, updated, score, verdict, data)
               VALUES (?,?,?,?,?,?,?j)
               ON CONFLICT(mint) DO UPDATE SET symbol=excluded.symbol, updated=excluded.updated,
               score=excluded.score, verdict=excluded.verdict, data=excluded.data""",
            (
                r["mint"],
                r.get("symbol"),
                now,
                now,
                r.get("score"),
                r.get("verdict"),
                _dumps(r),
            ),
        )

    async def token(self, mint: str) -> dict | None:
        rows = await self._fetch(
            "SELECT data, updated FROM tokens WHERE mint=?", (mint,)
        )
        return (
            {**_loads(rows[0]["data"]), "_stored_at": rows[0]["updated"]}
            if rows
            else None
        )

    async def save_token(self, result: dict) -> None:
        sql, args = self._token_upsert(result)
        await self._exec(sql, args)

    # ---- wallets ----
    async def add_wallet(
        self, address: str, label: str, kind: str, source: str
    ) -> None:
        """A manual add promotes an auto-discovered wallet to 'whale'; discovery never demotes one."""
        await self._exec(
            """INSERT INTO wallets(address, label, kind, source, added) VALUES (?,?,?,?,?)
               ON CONFLICT(address) DO UPDATE SET
               label=CASE WHEN excluded.label <> '' THEN excluded.label ELSE wallets.label END,
               kind=CASE WHEN wallets.kind='whale' THEN 'whale' ELSE excluded.kind END""",
            (address, label, kind, source, time.time()),
        )

    async def remove_wallet(self, address: str) -> bool:
        return await self._exec("DELETE FROM wallets WHERE address=?", (address,)) > 0

    async def wallets(self, kind: str | None = None) -> list[dict]:
        if kind:
            rows = await self._fetch(
                "SELECT * FROM wallets WHERE kind=? ORDER BY added DESC", (kind,)
            )
        else:
            rows = await self._fetch("SELECT * FROM wallets ORDER BY added DESC")
        return [{**r, "stats": _loads(r["stats"], {})} for r in rows]

    async def wallet_checked(
        self, address: str, stats: dict, last_signature: str | None = None
    ) -> None:
        await self._exec(
            """UPDATE wallets SET last_checked=?, stats=?j,
               last_signature=COALESCE(?, last_signature) WHERE address=?""",
            (time.time(), _dumps(stats), last_signature, address),
        )

    async def add_wallet_events(self, wallet: str, events: list[dict]) -> list[dict]:
        """Insert events; return only the ones not stored before (these are the ones to alert on)."""
        valid = [
            e
            for e in events
            if e.get("signature") and e.get("action") in ("buy", "sell")
        ]
        if not valid:
            return []
        rows = await self._tx(
            [
                (
                    """INSERT INTO wallet_events(signature, wallet, time, action, mint, data)
                   VALUES (?,?,?,?,?,?j) ON CONFLICT(signature, wallet) DO NOTHING RETURNING signature""",
                    (
                        e["signature"],
                        wallet,
                        e.get("time") or time.time(),
                        e["action"],
                        e.get("mint"),
                        _dumps(e),
                    ),
                )
                for e in valid
            ]
        )
        return [e for e, inserted in zip(valid, rows, strict=True) if inserted]

    async def wallet_events(
        self,
        limit: int = 100,
        wallet: str | None = None,
        mint: str | None = None,
        since: float | None = None,
    ) -> list[dict]:
        conds, args = [], []
        if wallet:
            conds.append("wallet=?")
            args.append(wallet)
        if mint:
            conds.append("mint=?")
            args.append(mint)
        if since:
            conds.append("time>=?")
            args.append(since)
        where = (" WHERE " + " AND ".join(conds)) if conds else ""
        rows = await self._fetch(
            f"SELECT wallet, data FROM wallet_events{where} ORDER BY time DESC LIMIT ?",
            (*args, limit),
        )
        return [{**_loads(r["data"]), "wallet": r["wallet"]} for r in rows]

    # ---- devs ----
    async def upsert_dev(self, address: str, rec: dict) -> None:
        """Counters only grow: a later partial look-up must not erase what an earlier one proved."""
        await self._exec(
            """INSERT INTO devs(address, best_mcap, best_mint, best_symbol, launches, successes,
                                migrations, rugs, updated, data)
               VALUES (?,?,?,?,?,?,?,?,?,?j)
               ON CONFLICT(address) DO UPDATE SET
               best_mint=CASE WHEN excluded.best_mcap >= devs.best_mcap THEN excluded.best_mint ELSE devs.best_mint END,
               best_symbol=CASE WHEN excluded.best_mcap >= devs.best_mcap THEN excluded.best_symbol ELSE devs.best_symbol END,
               best_mcap=GREATEST(devs.best_mcap, excluded.best_mcap),
               launches=GREATEST(devs.launches, excluded.launches),
               successes=GREATEST(devs.successes, excluded.successes),
               migrations=GREATEST(devs.migrations, excluded.migrations),
               rugs=GREATEST(devs.rugs, excluded.rugs),
               updated=excluded.updated, data=excluded.data""",
            (
                address,
                rec.get("best_mcap") or 0,
                rec.get("best_mint"),
                rec.get("best_symbol"),
                rec.get("launches") or 0,
                rec.get("successes") or 0,
                rec.get("migrations") or 0,
                rec.get("rugs") or 0,
                time.time(),
                _dumps(rec),
            ),
        )

    async def dev(self, address: str) -> dict | None:
        rows = await self._fetch("SELECT * FROM devs WHERE address=?", (address,))
        return {**rows[0], "data": _loads(rows[0]["data"], {})} if rows else None

    async def devs(self, min_successes: int = 1, limit: int = 200) -> list[dict]:
        rows = await self._fetch(
            "SELECT * FROM devs WHERE successes >= ? ORDER BY successes DESC, best_mcap DESC LIMIT ?",
            (min_successes, limit),
        )
        out = []
        for r in rows:
            data = _loads(r.pop("data"), {})
            launches = r["launches"] or 0
            r["success_rate"] = (
                round(100 * r["successes"] / launches, 1) if launches else None
            )
            r["rug_rate"] = round(100 * r["rugs"] / launches, 1) if launches else None
            r["sources"] = data.get("sources") or []
            r["winners"] = (data.get("winners") or [])[:10]
            out.append(r)
        return out

    # ---- news ----
    async def save_news(self, items: list[dict]) -> int:
        now = time.time()
        stmts = [
            (
                """INSERT INTO news(id, published, source, kind, data) VALUES (?,?,?,?,?j)
                   ON CONFLICT(id) DO NOTHING""",
                (
                    i["id"],
                    i.get("published") or now,
                    i["source"],
                    i.get("kind") or "news",
                    _dumps(i),
                ),
            )
            for i in items
        ]
        stmts.append(
            ("DELETE FROM news WHERE published < ?", (now - NEWS_RETENTION_S,))
        )
        await self._tx(stmts)
        return len(items)

    async def news(
        self, limit: int = 200, query: str | None = None, hours: float | None = None
    ) -> list[dict]:
        conds, args = [], []
        if hours:
            conds.append("published >= ?")
            args.append(time.time() - hours * 3600)
        if query:
            conds.append("lower(CAST(data AS TEXT)) LIKE ?")
            args.append(f"%{query.lower()}%")
        where = (" WHERE " + " AND ".join(conds)) if conds else ""
        rows = await self._fetch(
            f"SELECT data FROM news{where} ORDER BY published DESC LIMIT ?",
            (*args, limit),
        )
        return [_loads(r["data"]) for r in rows]

    # ---- alerts / notifications / kv ----
    async def should_alert(
        self, mint: str, score: float, cooldown_h: float = 6
    ) -> bool:
        """One alert per token per cooldown, unless the score rose by 10+ since the last one."""
        rows = await self._fetch("SELECT time, score FROM alerts WHERE mint=?", (mint,))
        if (
            rows
            and time.time() - rows[0]["time"] < cooldown_h * 3600
            and score < rows[0]["score"] + 10
        ):
            return False
        await self._exec(
            """INSERT INTO alerts(mint, time, score) VALUES (?,?,?)
               ON CONFLICT(mint) DO UPDATE SET time=excluded.time, score=excluded.score""",
            (mint, time.time(), score),
        )
        return True

    async def add_notification(self, kind: str, title: str, data: dict) -> dict:
        now = time.time()
        item = {
            "id": uuid.uuid4().hex[:16],
            "time": now,
            "kind": kind,
            "title": title,
            "data": data,
        }
        await self._tx(
            [
                (
                    "INSERT INTO notifications(id, time, kind, title, data) VALUES (?,?,?,?,?j)",
                    (item["id"], now, kind, title, _dumps(data)),
                ),
                (
                    "DELETE FROM notifications WHERE time < ?",
                    (now - NOTIFICATION_RETENTION_S,),
                ),
            ]
        )
        return item

    async def notifications(
        self, limit: int = 50, since: float | None = None
    ) -> list[dict]:
        if since:
            rows = await self._fetch(
                "SELECT * FROM notifications WHERE time > ? ORDER BY time DESC LIMIT ?",
                (since, limit),
            )
        else:
            rows = await self._fetch(
                "SELECT * FROM notifications ORDER BY time DESC LIMIT ?", (limit,)
            )
        return [{**r, "data": _loads(r["data"], {})} for r in rows]

    async def kv_set(self, key: str, value: Any) -> None:
        await self._exec(
            "INSERT INTO kv(key, value) VALUES (?,?j) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (key, _dumps(value)),
        )

    async def kv_get(self, key: str, default: Any = None) -> Any:
        rows = await self._fetch("SELECT value FROM kv WHERE key=?", (key,))
        return _loads(rows[0]["value"]) if rows else default

    async def counts(self) -> dict[str, int]:
        rows = await self._fetch(
            """SELECT (SELECT COUNT(*) FROM wallets WHERE kind='whale') AS whales,
                      (SELECT COUNT(*) FROM wallets WHERE kind='discovered') AS discovered_wallets,
                      (SELECT COUNT(*) FROM devs WHERE successes >= 1) AS proven_devs,
                      (SELECT COUNT(*) FROM news) AS news,
                      (SELECT COUNT(*) FROM tokens) AS tokens,
                      (SELECT COUNT(*) FROM hunts) AS hunts,
                      (SELECT COUNT(*) FROM filter_profiles) AS profiles"""
        )
        return {k: int(v or 0) for k, v in rows[0].items()}


class SQLiteStore(Store):
    """SQLite via a worker thread. One connection, serialised by a lock."""

    backend = "sqlite"

    def __init__(self, path: str | None = None):
        self.path = path or settings.database_path
        self._db: sqlite3.Connection | None = None
        self._lock = threading.Lock()

    async def open(self) -> None:
        await asyncio.to_thread(self._open_sync)

    def _open_sync(self) -> None:
        if self.path != ":memory:":
            os.makedirs(os.path.dirname(os.path.abspath(self.path)), exist_ok=True)
        db = sqlite3.connect(self.path, check_same_thread=False, isolation_level=None)
        db.row_factory = sqlite3.Row
        db.create_function(
            "GREATEST",
            -1,
            lambda *a: max(x for x in a if x is not None),
            deterministic=True,
        )
        db.execute("PRAGMA journal_mode=WAL")
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("PRAGMA busy_timeout=5000")
        db.executescript(SQLITE_SCHEMA.read_text())
        self._db = db

    async def close(self) -> None:
        if self._db is not None:
            db, self._db = self._db, None
            await asyncio.to_thread(db.close)

    @staticmethod
    def _sql(sql: str) -> str:
        return sql.replace("?j", "?")

    def _run(self, statements: list[tuple[str, tuple]], tx: bool) -> list[tuple[list[dict], int]]:
        """Each statement's (rows, rowcount); all-or-nothing when tx is true."""
        if self._db is None:
            raise RuntimeError("store is not open")
        out: list[tuple[list[dict], int]] = []
        with self._lock:
            if tx:
                self._db.execute("BEGIN IMMEDIATE")
            try:
                for sql, args in statements:
                    cur = self._db.execute(self._sql(sql), args)
                    rows = [dict(r) for r in cur.fetchall()] if cur.description else []
                    out.append((rows, cur.rowcount))
                if tx:
                    self._db.execute("COMMIT")
            except BaseException:
                if tx:
                    self._db.execute("ROLLBACK")
                raise
        return out

    async def _fetch(self, sql: str, args: tuple = ()) -> list[dict]:
        return (await asyncio.to_thread(self._run, [(sql, args)], False))[0][0]

    async def _exec(self, sql: str, args: tuple = ()) -> int:
        return (await asyncio.to_thread(self._run, [(sql, args)], False))[0][1]

    async def _tx(self, statements: list[tuple[str, tuple]]) -> list[list[dict]]:
        if not statements:
            return []
        return [rows for rows, _ in await asyncio.to_thread(self._run, statements, True)]


_PG_PARAM = re.compile(r"\?j|\?")


class PostgresStore(Store):
    """PostgreSQL through a psycopg async connection pool. Schema is applied by Atlas, never here."""

    backend = "postgres"

    def __init__(self, url: str, min_size: int = 1, max_size: int = 10):
        self.url = url
        self.min_size, self.max_size = min_size, max_size
        self._pool: Any = None

    async def open(self) -> None:
        from psycopg.rows import dict_row
        from psycopg_pool import AsyncConnectionPool

        self._pool = AsyncConnectionPool(
            self.url,
            min_size=self.min_size,
            max_size=self.max_size,
            open=False,
            kwargs={"row_factory": dict_row, "autocommit": True},
            name="hunter",
        )
        await self._pool.open(wait=True, timeout=30)
        rows = await self._fetch(
            "SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema()"
        )
        missing = sorted(set(REQUIRED_TABLES) - {r["table_name"] for r in rows})
        if missing:
            await self.close()
            raise RuntimeError(
                "database schema is missing tables "
                f"{missing}: run `atlas migrate apply --env railway` (see migrations/)"
            )

    async def close(self) -> None:
        if self._pool is not None:
            pool, self._pool = self._pool, None
            await pool.close()

    @staticmethod
    def _sql(sql: str) -> str:
        return _PG_PARAM.sub(lambda m: "%s::jsonb" if m.group(0) == "?j" else "%s", sql)

    async def _fetch(self, sql: str, args: tuple = ()) -> list[dict]:
        async with self._pool.connection() as conn:
            cur = await conn.execute(self._sql(sql), args)
            return list(await cur.fetchall()) if cur.description else []

    async def _exec(self, sql: str, args: tuple = ()) -> int:
        async with self._pool.connection() as conn:
            cur = await conn.execute(self._sql(sql), args)
            return cur.rowcount

    async def _tx(self, statements: list[tuple[str, tuple]]) -> list[list[dict]]:
        out: list[list[dict]] = []
        async with self._pool.connection() as conn, conn.transaction():
            for sql, args in statements:
                cur = await conn.execute(self._sql(sql), args)
                out.append(list(await cur.fetchall()) if cur.description else [])
        return out


def make_store(database_url: str | None = None) -> Store:
    url = settings.database_url if database_url is None else database_url
    if url and url.startswith(("postgres://", "postgresql://")):
        return PostgresStore(url, max_size=settings.db_pool_max)
    return SQLiteStore()


_store: Store | None = None


def get_store() -> Store:
    if _store is None:
        raise RuntimeError("store not initialised: call init_store() at startup")
    return _store


def set_store(store: Store | None) -> None:
    global _store
    _store = store


async def init_store(store: Store | None = None) -> Store:
    store = store or make_store()
    await store.open()
    set_store(store)
    log.info("store ready", extra={"backend": store.backend})
    return store
