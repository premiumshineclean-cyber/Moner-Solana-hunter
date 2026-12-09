"""Settings for Moner Trade Bot (Pocket Option signals), read from the environment at startup."""

from __future__ import annotations

import os
from dataclasses import dataclass, field


def _str(name: str, default: str = "") -> str:
    return (os.getenv(name) or default).strip()


def _float(name: str, default: float) -> float:
    try:
        return float(os.getenv(name, "") or default)
    except ValueError:
        return default


def _int(name: str, default: int) -> int:
    try:
        return int(float(os.getenv(name, "") or default))
    except ValueError:
        return default


def _default_db() -> str:
    path = _str("TRADER_DB_PATH")
    if path:
        return path
    return "/data/trader.db" if os.path.isdir("/data") else "./data/trader.db"


@dataclass
class TraderSettings:
    port: int = field(default_factory=lambda: _int("PORT", 8081))
    db_path: str = field(default_factory=_default_db)
    # Pocket Option payout on a win, as a fraction of the stake (0.80 = +80%).
    default_payout: float = field(
        default_factory=lambda: _float("TRADER_DEFAULT_PAYOUT", 0.80)
    )
    # A signal is "strong" only when the 95% lower bound of its tested win rate clears break-even.
    min_trades: int = field(default_factory=lambda: _int("TRADER_MIN_TRADES", 30))
    news_block_minutes: int = field(
        default_factory=lambda: _int("TRADER_NEWS_BLOCK_MIN", 30)
    )
    scan_cache_seconds: int = field(
        default_factory=lambda: _int("TRADER_SCAN_CACHE_SEC", 20)
    )
    auto_scan_minutes: int = field(
        default_factory=lambda: _int("TRADER_AUTO_SCAN_MIN", 5)
    )
    access_key: str = field(
        default_factory=lambda: _str("TRADER_ACCESS_KEY") or _str("APP_ACCESS_KEY")
    )
    rate_per_min: int = field(default_factory=lambda: _int("TRADER_RATE_PER_MIN", 60))
    alert_min_prob: float = field(
        default_factory=lambda: _float("TRADER_ALERT_MIN_PROB", 0.62)
    )
    telegram_bot_token: str = field(
        default_factory=lambda: (
            _str("TRADER_TELEGRAM_BOT_TOKEN") or _str("TELEGRAM_BOT_TOKEN")
        )
    )
    telegram_chat_id: str = field(
        default_factory=lambda: (
            _str("TRADER_TELEGRAM_CHAT_ID") or _str("TELEGRAM_CHAT_ID")
        )
    )
    discord_webhook_url: str = field(
        default_factory=lambda: _str("TRADER_DISCORD_WEBHOOK_URL")
    )
    log_level: str = field(default_factory=lambda: _str("LOG_LEVEL", "INFO"))
    log_format: str = field(default_factory=lambda: _str("LOG_FORMAT", "json"))


settings = TraderSettings()
