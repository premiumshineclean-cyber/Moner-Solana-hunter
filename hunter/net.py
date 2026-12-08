"""Shared HTTP layer: one client, per-host rate limits, retries, a small TTL cache.

Every fetch either returns real data or raises SourceError. Nothing here ever
fills in a guessed value, so callers can mark a field "unavailable" honestly.
"""

from __future__ import annotations

import asyncio
import logging
import re
import time
from typing import Any
from urllib.parse import urlparse

import httpx

from .config import settings

log = logging.getLogger("hunter.net")

USER_AGENT = "MonerSolanaHunter/1.0 (+https://github.com/premiumshineclean-cyber/Moner-Solana-hunter)"

# requests per minute per host (kept under each provider's published free limit)
HOST_RPM: dict[str, int] = {
    "api.dexscreener.com": 250,
    "api.geckoterminal.com": 28,
    "api.rugcheck.xyz": 60,
    "lite-api.jup.ag": 50,
    "api.mainnet-beta.solana.com": 80,
    "www.reddit.com": 20,
    "t.me": 20,
    "api.twitter.com": 15,
    "cryptopanic.com": 20,
}
DEFAULT_RPM = 120


_SECRET_RE = re.compile(
    r"(?i)(api[-_]?key|apikey|auth_token|token|key|secret|password)=([^&\s\"']+)"
    r"|(Bearer\s+)[A-Za-z0-9._~+/=-]+"
)


def redact(text: str) -> str:
    """Strip credentials (query-string keys, bearer tokens) from text bound for logs or the UI."""
    return _SECRET_RE.sub(
        lambda m: f"{m.group(1)}=***" if m.group(1) else f"{m.group(3)}***", str(text)
    )


class SourceError(Exception):
    def __init__(self, source: str, message: str):
        message = redact(message)
        super().__init__(f"{source}: {message}")
        self.source = source


class _Limiter:
    """Spaces requests evenly so a burst never trips a provider's limit."""

    def __init__(self, rpm: int):
        self.interval = 60.0 / max(rpm, 1)
        self._next = 0.0
        self._lock = asyncio.Lock()

    async def wait(self) -> None:
        async with self._lock:
            now = time.monotonic()
            delay = self._next - now
            self._next = max(now, self._next) + self.interval
        if delay > 0:
            await asyncio.sleep(delay)


class Net:
    def __init__(self, transport: httpx.AsyncBaseTransport | None = None):
        self._transport = transport
        self._client: httpx.AsyncClient | None = None
        self._limiters: dict[str, _Limiter] = {}
        self._cache: dict[str, tuple[float, Any]] = {}
        self.stats: dict[str, dict[str, int]] = {}

    @property
    def client(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = httpx.AsyncClient(
                timeout=settings.request_timeout,
                headers={"User-Agent": USER_AGENT},
                follow_redirects=True,
                transport=self._transport,
                limits=httpx.Limits(max_connections=40, max_keepalive_connections=20),
            )
        return self._client

    async def close(self) -> None:
        if self._client is not None:
            await self._client.aclose()
            self._client = None

    def _limiter(self, host: str) -> _Limiter:
        if host not in self._limiters:
            rpm = HOST_RPM.get(host, DEFAULT_RPM)
            if "helius" in host:
                rpm = 300
            self._limiters[host] = _Limiter(rpm)
        return self._limiters[host]

    def _stat(self, host: str, key: str) -> None:
        self.stats.setdefault(host, {"ok": 0, "error": 0})[key] += 1

    async def request(
        self,
        method: str,
        url: str,
        *,
        source: str,
        ttl: float = 0,
        retries: int = 2,
        as_text: bool = False,
        **kwargs: Any,
    ) -> Any:
        cache_key = f"{method} {url} {kwargs.get('params')} {kwargs.get('json')}"
        if ttl:
            hit = self._cache.get(cache_key)
            if hit and hit[0] > time.monotonic():
                return hit[1]
        host = urlparse(url).hostname or ""
        last_err = "unknown error"
        for attempt in range(retries + 1):
            await self._limiter(host).wait()
            try:
                resp = await self.client.request(method, url, **kwargs)
            except httpx.HTTPError as exc:
                last_err = f"{type(exc).__name__}: {exc}"
            else:
                if resp.status_code == 429 or resp.status_code >= 500:
                    last_err = f"HTTP {resp.status_code}"
                    retry_after = resp.headers.get("retry-after")
                    await asyncio.sleep(
                        min(float(retry_after), 10)
                        if retry_after and retry_after.isdigit()
                        else 1.5 * (attempt + 1)
                    )
                    continue
                if resp.status_code >= 400:
                    self._stat(host, "error")
                    raise SourceError(
                        source, f"HTTP {resp.status_code} for {urlparse(url).path}"
                    )
                try:
                    data = resp.text if as_text else resp.json()
                except ValueError as exc:
                    self._stat(host, "error")
                    raise SourceError(source, f"invalid JSON: {exc}") from exc
                self._stat(host, "ok")
                if ttl:
                    self._cache[cache_key] = (time.monotonic() + ttl, data)
                    if len(self._cache) > 5000:
                        self._prune()
                return data
            await asyncio.sleep(0.8 * (attempt + 1))
        self._stat(host, "error")
        raise SourceError(source, last_err)

    async def get(self, url: str, *, source: str, ttl: float = 0, **kw: Any) -> Any:
        return await self.request("GET", url, source=source, ttl=ttl, **kw)

    async def post(self, url: str, *, source: str, ttl: float = 0, **kw: Any) -> Any:
        return await self.request("POST", url, source=source, ttl=ttl, **kw)

    def _prune(self) -> None:
        now = time.monotonic()
        for k in [k for k, (exp, _) in self._cache.items() if exp <= now]:
            del self._cache[k]


net = Net()


def num(value: Any) -> float | None:
    """Parse a provider number; None when absent or not numeric (never 0 by default)."""
    if value is None or value == "":
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None
