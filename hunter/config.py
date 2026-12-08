"""All runtime settings come from environment variables (Railway → Variables)."""

from __future__ import annotations

import os
from dataclasses import dataclass, field


def _bool(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    if raw is None or raw == "":
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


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


def _list(name: str, default: list[str]) -> list[str]:
    raw = os.getenv(name)
    if not raw:
        return list(default)
    return [x.strip() for x in raw.split(",") if x.strip()]


DEFAULT_TELEGRAM_CHANNELS = ["solana", "SolanaNews", "dexscreener_trending"]


@dataclass
class Settings:
    # --- server ---
    port: int = field(default_factory=lambda: _int("PORT", 8080))
    database_path: str = field(
        default_factory=lambda: (
            os.getenv("DATABASE_PATH", "")
            or ("/data/hunter.db" if os.path.isdir("/data") else "./data/hunter.db")
        )
    )
    # PostgreSQL (production, schema owned by Atlas). Empty -> SQLite at database_path.
    database_url: str = field(default_factory=lambda: os.getenv("DATABASE_URL", ""))
    db_pool_max: int = field(default_factory=lambda: _int("DB_POOL_MAX", 10))
    access_key: str = field(default_factory=lambda: os.getenv("APP_ACCESS_KEY", ""))
    log_format: str = field(default_factory=lambda: os.getenv("LOG_FORMAT", "json"))
    write_rate_per_min: int = field(default_factory=lambda: _int("WRITE_RATE_PER_MIN", 30))
    log_level: str = field(default_factory=lambda: os.getenv("LOG_LEVEL", "INFO"))
    request_timeout: float = field(
        default_factory=lambda: _float("REQUEST_TIMEOUT_MS", 12000) / 1000
    )

    # --- on-chain / data keys (all optional) ---
    solana_rpc_url: str = field(
        default_factory=lambda: (
            os.getenv("SOLANA_RPC_URL", "")
            or (
                f"https://mainnet.helius-rpc.com/?api-key={os.getenv('HELIUS_API_KEY')}"
                if os.getenv("HELIUS_API_KEY")
                else "https://api.mainnet-beta.solana.com"
            )
        )
    )
    helius_api_key: str = field(default_factory=lambda: os.getenv("HELIUS_API_KEY", ""))
    cryptopanic_key: str = field(
        default_factory=lambda: os.getenv("CRYPTOPANIC_API_KEY", "")
    )
    twitter_bearer: str = field(
        default_factory=lambda: os.getenv("TWITTER_BEARER_TOKEN", "")
    )
    telegram_channels: list[str] = field(
        default_factory=lambda: _list("TELEGRAM_CHANNELS", DEFAULT_TELEGRAM_CHANNELS)
    )

    # --- hunt filters (defaults are the consensus numbers from the meme-coin-hunter skill) ---
    min_liq_usd: float = field(default_factory=lambda: _float("MIN_LIQ_USD", 20000))
    min_vol24_usd: float = field(default_factory=lambda: _float("MIN_VOL24_USD", 25000))
    min_mcap_usd: float = field(default_factory=lambda: _float("MIN_MCAP_USD", 30000))
    max_mcap_usd: float = field(
        default_factory=lambda: _float("MAX_MCAP_USD", 50_000_000)
    )
    max_age_hours: float = field(
        default_factory=lambda: _float("MAX_AGE_HOURS", 24 * 30)
    )
    min_txns_h1: int = field(default_factory=lambda: _int("MIN_TXNS_H1", 30))
    universe_cap: int = field(default_factory=lambda: _int("UNIVERSE_CAP", 3000))
    deep_limit: int = field(default_factory=lambda: _int("DEEP_LIMIT", 40))
    whale_trade_usd: float = field(
        default_factory=lambda: _float("WHALE_TRADE_USD", 3000)
    )
    successful_dev_mcap: float = field(
        default_factory=lambda: _float("SUCCESSFUL_DEV_MCAP", 1_000_000)
    )

    # --- automation ---
    auto_hunt: bool = field(default_factory=lambda: _bool("HUNTER_AUTO", True))
    hunt_interval_min: int = field(
        default_factory=lambda: _int("HUNT_INTERVAL_MIN", 15)
    )
    news_interval_min: int = field(default_factory=lambda: _int("NEWS_INTERVAL_MIN", 5))
    whale_interval_min: int = field(
        default_factory=lambda: _int("WHALE_INTERVAL_MIN", 3)
    )
    alert_min_score: float = field(
        default_factory=lambda: _float("ALERT_MIN_SCORE", 70)
    )

    # --- notifications ---
    discord_token: str = field(
        default_factory=lambda: os.getenv("DISCORD_BOT_TOKEN", "")
    )
    discord_channel_id: int = field(
        default_factory=lambda: _int("DISCORD_NOTIFY_CHANNEL_ID", 0)
    )
    discord_guild_id: int = field(default_factory=lambda: _int("DISCORD_GUILD_ID", 0))
    discord_webhook_url: str = field(
        default_factory=lambda: os.getenv("DISCORD_WEBHOOK_URL", "")
    )
    discord_bot_enabled: bool = field(
        default_factory=lambda: _bool("DISCORD_BOT_ENABLED", True)
    )
    telegram_bot_token: str = field(
        default_factory=lambda: os.getenv("TELEGRAM_BOT_TOKEN", "")
    )
    telegram_chat_id: str = field(
        default_factory=lambda: os.getenv("TELEGRAM_CHAT_ID", "")
    )
    public_url: str = field(
        default_factory=lambda: (
            os.getenv("PUBLIC_URL", "")
            or (
                f"https://{os.getenv('RAILWAY_PUBLIC_DOMAIN')}"
                if os.getenv("RAILWAY_PUBLIC_DOMAIN")
                else ""
            )
        )
    )


settings = Settings()
