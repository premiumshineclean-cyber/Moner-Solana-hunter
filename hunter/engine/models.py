"""Normalized records. Every value that a provider did not give stays None."""

from __future__ import annotations

import time
from dataclasses import asdict, dataclass, field
from typing import Any

SOL_MINT = "So11111111111111111111111111111111111111112"
# Majors and stables are not "hunts"; they are excluded from the universe.
EXCLUDED_MINTS = {
    SOL_MINT,
    "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",  # USDC
    "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",  # USDT
    "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",  # JUP
    "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So",  # mSOL
    "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn",  # JitoSOL
    "7dHbWXmci3dT8UFYWYZweBLXgycu7Y3iL6trKn1Y4ARj",  # stSOL
    "bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1",  # bSOL
    "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo",  # PYUSD
    "USDH1SM1ojwWUga67PGrgFWUHibbjqMvuMaDkRJTgkX",  # USDH
}


@dataclass
class Pair:
    """One liquidity pool for a token (best pool = highest USD liquidity)."""

    address: str
    dex: str | None = None
    url: str | None = None
    quote_symbol: str | None = None
    price_usd: float | None = None
    liquidity_usd: float | None = None
    fdv_usd: float | None = None
    mcap_usd: float | None = None
    created_at_ms: int | None = None
    volume: dict[str, float | None] = field(default_factory=dict)  # m5,h1,h6,h24
    price_change: dict[str, float | None] = field(
        default_factory=dict
    )  # m5,h1,h6,h24 (%)
    buys: dict[str, int | None] = field(default_factory=dict)
    sells: dict[str, int | None] = field(default_factory=dict)
    buyers: dict[str, int | None] = field(
        default_factory=dict
    )  # unique wallets (GeckoTerminal)
    sellers: dict[str, int | None] = field(default_factory=dict)
    source: str = ""


@dataclass
class Token:
    mint: str
    symbol: str | None = None
    name: str | None = None
    icon: str | None = None
    pair: Pair | None = None
    all_pair_addresses: list[str] = field(default_factory=list)
    links: dict[str, str] = field(default_factory=dict)  # website/twitter/telegram/...
    discovered_by: list[str] = field(default_factory=list)
    boosts: float | None = None
    jupiter: dict[str, Any] = field(
        default_factory=dict
    )  # organic score, audit, verified
    fetched_at: float = field(default_factory=time.time)

    def tag(self, source: str) -> None:
        if source not in self.discovered_by:
            self.discovered_by.append(source)

    @property
    def age_hours(self) -> float | None:
        if self.pair and self.pair.created_at_ms:
            return max(0.0, (time.time() * 1000 - self.pair.created_at_ms) / 3_600_000)
        return None

    def to_dict(self) -> dict[str, Any]:
        d = asdict(self)
        d["age_hours"] = self.age_hours
        return d


def merge_links(token: Token, links: dict[str, str]) -> None:
    for k, v in links.items():
        if v and k not in token.links:
            token.links[k] = v


def classify_link(kind: str | None, url: str | None) -> str | None:
    """Map provider link labels to website/twitter/telegram/discord."""
    u = (url or "").lower()
    k = (kind or "").lower()
    if "twitter" in k or "x.com/" in u or "twitter.com/" in u:
        return "twitter"
    if "telegram" in k or "t.me/" in u:
        return "telegram"
    if "discord" in k or "discord.gg" in u or "discord.com" in u:
        return "discord"
    if "website" in k or k == "" or k == "web":
        return "website" if u.startswith("http") else None
    return k or None
