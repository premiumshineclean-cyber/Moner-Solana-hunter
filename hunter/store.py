"""SQLite persistence (Railway volume at /data keeps it across deploys)."""

from __future__ import annotations

import json
import os
import sqlite3
import threading
import time
from typing import Any

from .config import settings

SCHEMA = """
CREATE TABLE IF NOT EXISTS hunts (
  id TEXT PRIMARY KEY, started REAL, finished REAL, status TEXT, trigger TEXT,
  params TEXT, stats TEXT, error TEXT
);
CREATE TABLE IF NOT EXISTS results (
  hunt_id TEXT, mint TEXT, rank INTEGER, score REAL, verdict TEXT, data TEXT,
  PRIMARY KEY (hunt_id, mint)
);
CREATE TABLE IF NOT EXISTS tokens (
  mint TEXT PRIMARY KEY, symbol TEXT, first_seen REAL, updated REAL, score REAL, verdict TEXT, data TEXT
);
CREATE TABLE IF NOT EXISTS wallets (
  address TEXT PRIMARY KEY, label TEXT, kind TEXT, source TEXT, added REAL, last_checked REAL, stats TEXT
);
CREATE TABLE IF NOT EXISTS wallet_events (
  signature TEXT PRIMARY KEY, wallet TEXT, time REAL, action TEXT, mint TEXT, data TEXT
);
CREATE INDEX IF NOT EXISTS ix_wallet_events_time ON wallet_events(time DESC);
CREATE TABLE IF NOT EXISTS devs (
  address TEXT PRIMARY KEY, best_mcap REAL, best_mint TEXT, best_symbol TEXT, launches INTEGER,
  successes INTEGER, migrations INTEGER, rugs INTEGER, updated REAL, data TEXT
);
CREATE TABLE IF NOT EXISTS news (
  id TEXT PRIMARY KEY, published REAL, source TEXT, data TEXT
);
CREATE INDEX IF NOT EXISTS ix_news_pub ON news(published DESC);
CREATE TABLE IF NOT EXISTS alerts (mint TEXT PRIMARY KEY, time REAL, score REAL);
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT);
"""


class Store:
    def __init__(self, path: str | None = None):
        self.path = path or settings.database_path
        if self.path != ":memory:":
            os.makedirs(os.path.dirname(os.path.abspath(self.path)), exist_ok=True)
        self._db = sqlite3.connect(self.path, check_same_thread=False)
        self._db.row_factory = sqlite3.Row
        self._lock = threading.Lock()
        with self._lock:
            self._db.execute("PRAGMA journal_mode=WAL")
            self._db.executescript(SCHEMA)
            self._db.commit()

    def _exec(self, sql: str, args: tuple = ()) -> list[sqlite3.Row]:
        with self._lock:
            cur = self._db.execute(sql, args)
            rows = cur.fetchall()
            self._db.commit()
            return rows

    def _many(self, sql: str, rows: list[tuple]) -> None:
        with self._lock:
            self._db.executemany(sql, rows)
            self._db.commit()

    # ---- hunts ----
    def hunt_start(self, hunt_id: str, trigger: str, params: dict) -> None:
        self._exec(
            "INSERT INTO hunts(id, started, status, trigger, params) VALUES (?,?,?,?,?)",
            (hunt_id, time.time(), "running", trigger, json.dumps(params)),
        )

    def hunt_finish(
        self, hunt_id: str, status: str, stats: dict, error: str | None = None
    ) -> None:
        self._exec(
            "UPDATE hunts SET finished=?, status=?, stats=?, error=? WHERE id=?",
            (time.time(), status, json.dumps(stats), error, hunt_id),
        )

    def save_results(self, hunt_id: str, results: list[dict]) -> None:
        now = time.time()
        self._many(
            "INSERT OR REPLACE INTO results VALUES (?,?,?,?,?,?)",
            [
                (hunt_id, r["mint"], i + 1, r["score"], r["verdict"], json.dumps(r))
                for i, r in enumerate(results)
            ],
        )
        self._many(
            """INSERT INTO tokens(mint, symbol, first_seen, updated, score, verdict, data) VALUES (?,?,?,?,?,?,?)
                      ON CONFLICT(mint) DO UPDATE SET symbol=excluded.symbol, updated=excluded.updated,
                      score=excluded.score, verdict=excluded.verdict, data=excluded.data""",
            [
                (
                    r["mint"],
                    r.get("symbol"),
                    now,
                    now,
                    r["score"],
                    r["verdict"],
                    json.dumps(r),
                )
                for r in results
            ],
        )

    def hunts(self, limit: int = 20) -> list[dict]:
        rows = self._exec("SELECT * FROM hunts ORDER BY started DESC LIMIT ?", (limit,))
        return [
            {
                **dict(r),
                "params": json.loads(r["params"] or "{}"),
                "stats": json.loads(r["stats"] or "{}"),
            }
            for r in rows
        ]

    def hunt_results(self, hunt_id: str) -> list[dict]:
        rows = self._exec(
            "SELECT data FROM results WHERE hunt_id=? ORDER BY rank", (hunt_id,)
        )
        return [json.loads(r["data"]) for r in rows]

    def latest_finished_hunt(self) -> dict | None:
        rows = self._exec(
            "SELECT id FROM hunts WHERE status='done' ORDER BY finished DESC LIMIT 1"
        )
        return {"id": rows[0]["id"]} if rows else None

    def token(self, mint: str) -> dict | None:
        rows = self._exec("SELECT data, updated FROM tokens WHERE mint=?", (mint,))
        return (
            {**json.loads(rows[0]["data"]), "_stored_at": rows[0]["updated"]}
            if rows
            else None
        )

    def save_token(self, result: dict) -> None:
        self.save_results("_lookup", [result])

    # ---- wallets ----
    def add_wallet(self, address: str, label: str, kind: str, source: str) -> None:
        self._exec(
            """INSERT INTO wallets(address, label, kind, source, added) VALUES (?,?,?,?,?)
                      ON CONFLICT(address) DO UPDATE SET label=excluded.label, kind=excluded.kind""",
            (address, label, kind, source, time.time()),
        )

    def remove_wallet(self, address: str) -> bool:
        before = len(self._exec("SELECT 1 FROM wallets WHERE address=?", (address,)))
        self._exec("DELETE FROM wallets WHERE address=?", (address,))
        return before > 0

    def wallets(self) -> list[dict]:
        return [
            {**dict(r), "stats": json.loads(r["stats"] or "{}")}
            for r in self._exec("SELECT * FROM wallets ORDER BY added DESC")
        ]

    def wallet_checked(self, address: str, stats: dict) -> None:
        self._exec(
            "UPDATE wallets SET last_checked=?, stats=? WHERE address=?",
            (time.time(), json.dumps(stats), address),
        )

    def add_wallet_events(self, wallet: str, events: list[dict]) -> list[dict]:
        """Insert events; return only the ones not seen before (for alerts)."""
        new = []
        for e in events:
            if not e.get("signature"):
                continue
            if not self._exec(
                "SELECT 1 FROM wallet_events WHERE signature=?", (e["signature"],)
            ):
                self._exec(
                    "INSERT INTO wallet_events VALUES (?,?,?,?,?,?)",
                    (
                        e["signature"],
                        wallet,
                        e.get("time") or time.time(),
                        e["action"],
                        e.get("mint"),
                        json.dumps(e),
                    ),
                )
                new.append(e)
        return new

    def wallet_events(self, limit: int = 100, wallet: str | None = None) -> list[dict]:
        if wallet:
            rows = self._exec(
                "SELECT wallet, data FROM wallet_events WHERE wallet=? ORDER BY time DESC LIMIT ?",
                (wallet, limit),
            )
        else:
            rows = self._exec(
                "SELECT wallet, data FROM wallet_events ORDER BY time DESC LIMIT ?",
                (limit,),
            )
        return [{**json.loads(r["data"]), "wallet": r["wallet"]} for r in rows]

    # ---- devs ----
    def upsert_dev(self, address: str, rec: dict) -> None:
        self._exec(
            """INSERT INTO devs VALUES (?,?,?,?,?,?,?,?,?,?)
                      ON CONFLICT(address) DO UPDATE SET best_mcap=max(coalesce(devs.best_mcap,0), excluded.best_mcap),
                      best_mint=CASE WHEN excluded.best_mcap >= coalesce(devs.best_mcap,0) THEN excluded.best_mint ELSE devs.best_mint END,
                      best_symbol=CASE WHEN excluded.best_mcap >= coalesce(devs.best_mcap,0) THEN excluded.best_symbol ELSE devs.best_symbol END,
                      launches=max(coalesce(devs.launches,0), excluded.launches),
                      successes=max(coalesce(devs.successes,0), excluded.successes),
                      migrations=max(coalesce(devs.migrations,0), excluded.migrations),
                      rugs=max(coalesce(devs.rugs,0), excluded.rugs), updated=excluded.updated, data=excluded.data""",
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
                json.dumps(rec),
            ),
        )

    def dev(self, address: str) -> dict | None:
        rows = self._exec("SELECT * FROM devs WHERE address=?", (address,))
        return dict(rows[0]) if rows else None

    def devs(self, min_successes: int = 1, limit: int = 200) -> list[dict]:
        rows = self._exec(
            "SELECT * FROM devs WHERE successes >= ? ORDER BY best_mcap DESC LIMIT ?",
            (min_successes, limit),
        )
        return [{k: v for k, v in dict(r).items() if k != "data"} for r in rows]

    # ---- news ----
    def save_news(self, items: list[dict]) -> None:
        self._many(
            "INSERT OR IGNORE INTO news VALUES (?,?,?,?)",
            [
                (i["id"], i.get("published") or time.time(), i["source"], json.dumps(i))
                for i in items
            ],
        )
        self._exec("DELETE FROM news WHERE published < ?", (time.time() - 7 * 86400,))

    def news(
        self, limit: int = 200, query: str | None = None, hours: float | None = None
    ) -> list[dict]:
        sql, args = "SELECT data FROM news", []
        conds = []
        if hours:
            conds.append("published >= ?")
            args.append(time.time() - hours * 3600)
        if query:
            conds.append("lower(data) LIKE ?")
            args.append(f"%{query.lower()}%")
        if conds:
            sql += " WHERE " + " AND ".join(conds)
        sql += " ORDER BY published DESC LIMIT ?"
        args.append(limit)
        return [json.loads(r["data"]) for r in self._exec(sql, tuple(args))]

    # ---- alerts / kv ----
    def should_alert(self, mint: str, score: float, cooldown_h: float = 6) -> bool:
        rows = self._exec("SELECT time, score FROM alerts WHERE mint=?", (mint,))
        if (
            rows
            and time.time() - rows[0]["time"] < cooldown_h * 3600
            and score < rows[0]["score"] + 10
        ):
            return False
        self._exec(
            "INSERT OR REPLACE INTO alerts VALUES (?,?,?)", (mint, time.time(), score)
        )
        return True

    def kv_set(self, key: str, value: Any) -> None:
        self._exec("INSERT OR REPLACE INTO kv VALUES (?,?)", (key, json.dumps(value)))

    def kv_get(self, key: str, default: Any = None) -> Any:
        rows = self._exec("SELECT value FROM kv WHERE key=?", (key,))
        return json.loads(rows[0]["value"]) if rows else default


_store: Store | None = None


def get_store() -> Store:
    global _store
    if _store is None:
        _store = Store()
    return _store


def set_store(store: Store) -> None:
    global _store
    _store = store
