"""OHLCV candles as numpy arrays, plus resampling to a higher timeframe."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np


@dataclass
class Candles:
    """Closed candles in time order. t = open time in Unix seconds; interval in seconds."""

    t: np.ndarray
    o: np.ndarray
    h: np.ndarray
    l: np.ndarray
    c: np.ndarray
    v: np.ndarray
    interval: int = 60
    source: str = ""

    def __len__(self) -> int:
        return len(self.t)

    @classmethod
    def from_rows(
        cls,
        rows: list[tuple[float, float, float, float, float, float]],
        interval: int,
        source: str,
    ) -> Candles:
        """Build from (t, o, h, l, c, v) rows: sorts, drops duplicates and invalid prices."""
        clean: dict[int, tuple[float, ...]] = {}
        for r in rows:
            t, o, h, lo, c, v = r
            if None in (t, o, h, lo, c):
                continue
            if not (o > 0 and h > 0 and lo > 0 and c > 0):
                continue
            clean[int(t)] = (o, max(h, o, c), min(lo, o, c), c, v or 0.0)
        ts = sorted(clean)
        arr = np.array([clean[t] for t in ts], dtype=float).reshape(-1, 5)
        return cls(
            t=np.array(ts, dtype=np.int64),
            o=arr[:, 0],
            h=arr[:, 1],
            l=arr[:, 2],
            c=arr[:, 3],
            v=arr[:, 4],
            interval=interval,
            source=source,
        )

    def tail(self, n: int) -> Candles:
        return Candles(
            self.t[-n:],
            self.o[-n:],
            self.h[-n:],
            self.l[-n:],
            self.c[-n:],
            self.v[-n:],
            self.interval,
            self.source,
        )

    def drop_open(self, now: float) -> Candles:
        """Drop candles that have not closed yet at `now`."""
        keep = self.t + self.interval <= now
        if keep.all():
            return self
        return Candles(
            self.t[keep],
            self.o[keep],
            self.h[keep],
            self.l[keep],
            self.c[keep],
            self.v[keep],
            self.interval,
            self.source,
        )

    def last_close_time(self) -> int | None:
        return int(self.t[-1]) + self.interval if len(self) else None


def resample(c: Candles, minutes: int) -> Candles:
    """Aggregate candles into `minutes`-long bars aligned to the epoch.

    A bucket is kept only when its last base candle is present, so a half-built higher
    candle is never treated as closed.
    """
    size = minutes * 60
    if len(c) == 0:
        return Candles(
            c.t[:0], c.o[:0], c.h[:0], c.l[:0], c.c[:0], c.v[:0], size, c.source
        )
    bucket = c.t // size
    starts = np.flatnonzero(np.r_[True, bucket[1:] != bucket[:-1]])
    ends = np.r_[starts[1:], len(c)] - 1
    h = np.maximum.reduceat(c.h, starts)
    lo = np.minimum.reduceat(c.l, starts)
    v = np.add.reduceat(c.v, starts)
    complete = c.t[ends] + c.interval >= (bucket[ends] + 1) * size
    # the first bucket may start before the history does: keep it only if it is whole
    complete[0] &= c.t[starts[0]] == bucket[starts[0]] * size
    return Candles(
        t=(bucket[starts] * size)[complete],
        o=c.o[starts][complete],
        h=h[complete],
        l=lo[complete],
        c=c.c[ends][complete],
        v=v[complete],
        interval=size,
        source=c.source,
    )
