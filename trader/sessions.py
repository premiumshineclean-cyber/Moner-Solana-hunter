"""Forex trading sessions in their local time zones (daylight saving handled by zoneinfo)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

SESSIONS = [
    ("sydney", "سيدني", "Australia/Sydney", 7, 16, ("AUD", "NZD")),
    ("tokyo", "طوكيو", "Asia/Tokyo", 9, 18, ("JPY", "AUD", "NZD")),
    ("london", "لندن", "Europe/London", 8, 17, ("GBP", "EUR", "CHF")),
    ("new_york", "نيويورك", "America/New_York", 8, 17, ("USD", "CAD")),
]


def forex_open(now: datetime) -> bool:
    """Spot forex trades from Sunday 17:00 to Friday 17:00 New York time."""
    ny = now.astimezone(ZoneInfo("America/New_York"))
    wd, hour = ny.weekday(), ny.hour
    if wd == 5:
        return False
    if wd == 6:
        return hour >= 17
    if wd == 4:
        return hour < 17
    return True


def _is_open(local: datetime, start: int, end: int) -> bool:
    return local.weekday() < 5 and start <= local.hour < end


def status(now: datetime | None = None) -> dict:
    now = now or datetime.now(UTC)
    fx = forex_open(now)
    rows = []
    active_ccy: set[str] = set()
    for key, ar, tz, start, end, ccys in SESSIONS:
        local = now.astimezone(ZoneInfo(tz))
        is_open = fx and _is_open(local, start, end)
        if is_open:
            active_ccy.update(ccys)
        # next opening, scanning hour by hour (at most 8 days)
        nxt = None
        if not is_open:
            probe = local.replace(minute=0, second=0, microsecond=0)
            for _ in range(24 * 8):
                probe += timedelta(hours=1)
                if _is_open(probe, start, end) and forex_open(probe.astimezone(UTC)):
                    nxt = int(probe.timestamp())
                    break
        rows.append(
            {
                "key": key,
                "name_ar": ar,
                "open": is_open,
                "local_time": local.strftime("%H:%M"),
                "hours": f"{start:02d}:00-{end:02d}:00",
                "next_open": nxt,
                "currencies": list(ccys),
            }
        )
    open_keys = {r["key"] for r in rows if r["open"]}
    overlap = None
    if {"london", "new_york"} <= open_keys:
        overlap = "تداخل لندن ونيويورك: أعلى سيولة في اليوم"
    elif {"tokyo", "london"} <= open_keys:
        overlap = "تداخل طوكيو ولندن"
    elif {"sydney", "tokyo"} <= open_keys:
        overlap = "تداخل سيدني وطوكيو"
    return {
        "now": int(now.timestamp()),
        "forex_open": fx,
        "sessions": rows,
        "overlap": overlap,
        "active_currencies": sorted(active_ccy),
        "weekend_note": None
        if fx
        else "سوق العملات مغلق (عطلة نهاية الأسبوع): Pocket Option يعرض أصول OTC فقط، "
        "وأسعارها يولّدها الوسيط ولا يمكن تحليلها من مصدر خارجي. الكريبتو متاح.",
    }
