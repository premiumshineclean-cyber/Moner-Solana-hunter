"""Live track record: every signal the bot issues is stored, then settled with the real
price at expiry. This forward record is the honest measure of the bot, not the backtest."""

from __future__ import annotations

import asyncio
import os
import sqlite3
import threading
import time
from typing import Any

SCHEMA = """
CREATE TABLE IF NOT EXISTS signals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at INTEGER NOT NULL,
  asset TEXT NOT NULL,
  expiry_min INTEGER NOT NULL,
  direction TEXT NOT NULL,
  tier TEXT NOT NULL,
  probability REAL,
  payout REAL,
  entry_time INTEGER NOT NULL,
  entry_price REAL NOT NULL,
  expires_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  exit_price REAL,
  settled_at INTEGER,
  UNIQUE (asset, expiry_min, entry_time)
);
CREATE INDEX IF NOT EXISTS signals_status ON signals (status, expires_at);
CREATE INDEX IF NOT EXISTS signals_created ON signals (created_at);
"""


class Tracker:
    def __init__(self, path: str):
        self.path = path
        self._lock = threading.Lock()
        self._db: sqlite3.Connection | None = None

    def open(self) -> None:
        if self.path != ":memory:":
            os.makedirs(os.path.dirname(os.path.abspath(self.path)), exist_ok=True)
        self._db = sqlite3.connect(self.path, check_same_thread=False)
        self._db.row_factory = sqlite3.Row
        self._db.executescript(SCHEMA)
        self._db.commit()

    def close(self) -> None:
        if self._db is not None:
            self._db.close()
            self._db = None

    def _run(self, sql: str, args: tuple = (), many: bool = False) -> list[dict]:
        assert self._db is not None, "tracker not opened"
        with self._lock:
            cur = self._db.execute(sql, args)
            rows = [dict(r) for r in cur.fetchall()] if cur.description else []
            self._db.commit()
            return rows

    async def q(self, sql: str, args: tuple = ()) -> list[dict]:
        return await asyncio.to_thread(self._run, sql, args)

    async def record(self, sig: dict) -> bool:
        """Store a signal; returns False when the same signal was already recorded."""
        rows = await self.q(
            "INSERT OR IGNORE INTO signals (created_at, asset, expiry_min, direction, tier, "
            "probability, payout, entry_time, entry_price, expires_at) "
            "VALUES (?,?,?,?,?,?,?,?,?,?) RETURNING id",
            (
                int(time.time()),
                sig["asset"],
                sig["expiry_min"],
                sig["direction"],
                sig["tier"],
                sig.get("probability"),
                sig.get("payout"),
                sig["entry_time"],
                sig["entry_price"],
                sig["entry_time"] + sig["expiry_min"] * 60,
            ),
        )
        return bool(rows)

    async def pending(self, now: float) -> list[dict]:
        return await self.q(
            "SELECT * FROM signals WHERE status='pending' AND expires_at <= ? ORDER BY expires_at",
            (int(now),),
        )

    async def settle(self, sig_id: int, exit_price: float | None, status: str) -> None:
        await self.q(
            "UPDATE signals SET status=?, exit_price=?, settled_at=? WHERE id=?",
            (status, exit_price, int(time.time()), sig_id),
        )

    async def recent(self, limit: int = 50) -> list[dict]:
        return await self.q("SELECT * FROM signals ORDER BY id DESC LIMIT ?", (limit,))

    async def stats(self, since: int = 0) -> dict[str, Any]:
        rows = await self.q(
            "SELECT tier, expiry_min, asset, status, payout FROM signals "
            "WHERE status IN ('win','loss','tie') AND created_at >= ?",
            (since,),
        )
        pending = await self.q(
            "SELECT COUNT(*) AS n FROM signals WHERE status='pending'"
        )

        def agg(items: list[dict]) -> dict:
            wins = sum(1 for r in items if r["status"] == "win")
            losses = sum(1 for r in items if r["status"] == "loss")
            n = wins + losses
            profit = (
                sum((r["payout"] or 0.8) for r in items if r["status"] == "win")
                - losses
            )
            return {
                "trades": n,
                "wins": wins,
                "losses": losses,
                "ties": sum(1 for r in items if r["status"] == "tie"),
                "win_rate": round(wins / n, 4) if n else None,
                "profit_units": round(profit, 2),
            }

        def group(key: str) -> dict:
            out: dict[str, list] = {}
            for r in rows:
                out.setdefault(str(r[key]), []).append(r)
            return {k: agg(v) for k, v in sorted(out.items())}

        return {
            "overall": agg(rows),
            "by_tier": group("tier"),
            "by_expiry": group("expiry_min"),
            "by_asset": group("asset"),
            "pending": pending[0]["n"] if pending else 0,
        }


def outcome(direction: str, entry: float, exit_price: float) -> str:
    if exit_price == entry:
        return "tie"  # Pocket Option refunds the stake on an exact draw
    up = exit_price > entry
    return "win" if up == (direction == "up") else "loss"
