"""1-minute candles from public feeds.

- Forex, commodities, indices, stocks: Yahoo Finance chart API (query1, then query2).
- Crypto: Binance spot klines (api.binance.com, then data-api.binance.vision), then OKX.

Only closed candles are returned. A feed that fails raises SourceError; the caller marks
the asset as unavailable instead of guessing.
"""

from __future__ import annotations

import time
from typing import Any

from hunter.net import HOST_RPM, SourceError, net, num

from ..assets import Asset
from ..engine.candles import Candles

HOST_RPM.update(
    {
        "query1.finance.yahoo.com": 60,
        "query2.finance.yahoo.com": 60,
        "api.binance.com": 600,
        "data-api.binance.vision": 600,
        "www.okx.com": 300,
    }
)

BROWSER_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0 Safari/537.36"
)
YAHOO_HOSTS = ("query1.finance.yahoo.com", "query2.finance.yahoo.com")
BINANCE_HOSTS = ("api.binance.com", "data-api.binance.vision")

# status per provider for the "sources" panel
STATUS: dict[str, dict[str, Any]] = {}


def _mark(provider: str, ok: bool, detail: str = "") -> None:
    rec = STATUS.setdefault(
        provider, {"ok": 0, "errors": 0, "last_ok": None, "last_error": None}
    )
    if ok:
        rec["ok"] += 1
        rec["last_ok"] = time.time()
    else:
        rec["errors"] += 1
        rec["last_error"] = {"at": time.time(), "detail": detail[:200]}


def parse_yahoo(data: dict, interval: int = 60) -> list[tuple]:
    try:
        res = data["chart"]["result"][0]
        ts = res.get("timestamp") or []
        q = res["indicators"]["quote"][0]
    except (KeyError, IndexError, TypeError) as exc:
        err = (data.get("chart") or {}).get("error") if isinstance(data, dict) else None
        raise SourceError("yahoo", f"unexpected response: {err or exc}") from exc
    rows = []
    for k, t in enumerate(ts):
        o, h, lo, c = (num(q[f][k]) for f in ("open", "high", "low", "close"))
        v = num((q.get("volume") or [None] * len(ts))[k]) or 0.0
        rows.append((t, o, h, lo, c, v))
    return rows


def parse_binance(data: list) -> list[tuple]:
    if not isinstance(data, list):
        raise SourceError("binance", "unexpected response")
    return [
        (int(r[0]) // 1000, num(r[1]), num(r[2]), num(r[3]), num(r[4]), num(r[5]))
        for r in data
    ]


def parse_okx(data: dict) -> list[tuple]:
    if not isinstance(data, dict) or data.get("code") not in ("0", 0):
        raise SourceError(
            "okx", f"error {data.get('code') if isinstance(data, dict) else '?'}"
        )
    rows = []
    for r in data.get("data") or []:
        if len(r) > 8 and str(r[8]) == "0":  # candle not confirmed (still open)
            continue
        rows.append(
            (int(r[0]) // 1000, num(r[1]), num(r[2]), num(r[3]), num(r[4]), num(r[5]))
        )
    return rows


async def _yahoo(asset: Asset, range_: str, ttl: float) -> Candles:
    last: Exception | None = None
    for host in YAHOO_HOSTS:
        url = f"https://{host}/v8/finance/chart/{asset.symbol}"
        try:
            data = await net.get(
                url,
                source="yahoo",
                ttl=ttl,
                params={"interval": "1m", "range": range_, "includePrePost": "false"},
                headers={"User-Agent": BROWSER_UA, "Accept": "application/json"},
            )
            rows = parse_yahoo(data)
            _mark("yahoo", True)
            return Candles.from_rows(rows, 60, "Yahoo Finance")
        except SourceError as exc:
            last = exc
            _mark("yahoo", False, str(exc))
    raise SourceError("yahoo", str(last))


async def _binance(asset: Asset, pages: int, ttl: float) -> Candles:
    last: Exception | None = None
    for host in BINANCE_HOSTS:
        rows: list[tuple] = []
        end: int | None = None
        try:
            for _ in range(pages):
                params: dict[str, Any] = {
                    "symbol": asset.symbol,
                    "interval": "1m",
                    "limit": 1000,
                }
                if end is not None:
                    params["endTime"] = end
                data = await net.get(
                    f"https://{host}/api/v3/klines",
                    source="binance",
                    ttl=ttl,
                    params=params,
                )
                page = parse_binance(data)
                if not page:
                    break
                rows = page + rows
                end = page[0][0] * 1000 - 1
            _mark("binance", True)
            return Candles.from_rows(rows, 60, "Binance")
        except SourceError as exc:
            last = exc
            _mark("binance", False, str(exc))
    if asset.okx:
        try:
            rows = []
            after: str | None = None
            for _ in range(pages * 3):
                params = {"instId": asset.okx, "bar": "1m", "limit": 300}
                if after:
                    params["after"] = after
                data = await net.get(
                    "https://www.okx.com/api/v5/market/history-candles",
                    source="okx",
                    ttl=ttl,
                    params=params,
                )
                page = parse_okx(data)
                if not page:
                    break
                rows.extend(page)
                after = str(min(r[0] for r in page) * 1000)
            _mark("okx", True)
            return Candles.from_rows(rows, 60, "OKX")
        except SourceError as exc:
            last = exc
            _mark("okx", False, str(exc))
    raise SourceError("crypto", str(last))


async def candles(
    asset: Asset, *, ttl: float = 40, now: float | None = None
) -> Candles:
    """About 3-5 days of closed 1-minute candles for the asset."""
    if asset.provider == "binance":
        c = await _binance(asset, pages=5, ttl=ttl)
    else:
        c = await _yahoo(asset, "5d", ttl)
    return c.drop_open(now if now is not None else time.time())
