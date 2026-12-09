"""Economic calendar (ForexFactory weekly feed) and crypto Fear & Greed index.

High-impact releases (rates, CPI, NFP...) move prices hard and at random for a few minutes,
so assets whose currency is affected get no signal around them.
"""

from __future__ import annotations

import time
from datetime import datetime
from typing import Any

from hunter.net import HOST_RPM, SourceError, net

from ..assets import Asset
from .market import _mark

FF_URL = "https://nfs.faireconomy.media/ff_calendar_thisweek.json"
FNG_URL = "https://api.alternative.me/fng/"
HOST_RPM.update({"nfs.faireconomy.media": 2, "api.alternative.me": 10})

IMPACT_AR = {"High": "قوي", "Medium": "متوسط", "Low": "ضعيف", "Holiday": "عطلة"}

_last_good: list[dict] = []


def parse_calendar(data: Any) -> list[dict]:
    if not isinstance(data, list):
        raise SourceError("forexfactory", "unexpected response")
    out = []
    for e in data:
        try:
            ts = datetime.fromisoformat(str(e["date"])).timestamp()
        except (KeyError, ValueError):
            continue
        out.append(
            {
                "title": e.get("title") or "",
                "currency": (e.get("country") or "").upper(),
                "time": int(ts),
                "impact": e.get("impact") or "",
                "impact_ar": IMPACT_AR.get(e.get("impact") or "", ""),
                "forecast": e.get("forecast") or None,
                "previous": e.get("previous") or None,
            }
        )
    out.sort(key=lambda e: e["time"])
    return out


async def events() -> list[dict]:
    """This week's events. On failure, the last good copy (or an empty list) is returned and
    the failure is recorded on the sources panel."""
    global _last_good
    try:
        data = await net.get(FF_URL, source="forexfactory", ttl=1800)
        _last_good = parse_calendar(data)
        _mark("forexfactory", True)
    except SourceError as exc:
        _mark("forexfactory", False, str(exc))
    return _last_good


def blocking_event(
    asset: Asset, evs: list[dict], window_min: int, now: float | None = None
) -> dict | None:
    """The nearest high-impact event for the asset's currencies within +-window minutes."""
    now = now if now is not None else time.time()
    best = None
    for e in evs:
        if e["impact"] != "High":
            continue
        if e["currency"] not in asset.currencies and e["currency"] != "ALL":
            continue
        dt = e["time"] - now
        if -window_min * 60 <= dt <= window_min * 60 and (
            best is None or abs(dt) < abs(best["time"] - now)
        ):
            best = e
    return best


async def fear_greed() -> dict | None:
    try:
        data = await net.get(FNG_URL, source="alternative.me", ttl=1800)
        item = (data.get("data") or [None])[0]
        _mark("alternative.me", True)
        if not item:
            return None
        return {"value": int(item["value"]), "label": item.get("value_classification")}
    except (SourceError, KeyError, ValueError, TypeError, AttributeError) as exc:
        _mark("alternative.me", False, str(exc))
        return None
