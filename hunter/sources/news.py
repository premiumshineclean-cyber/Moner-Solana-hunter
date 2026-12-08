"""News and social collectors. Each item keeps its original link, source and timestamp."""

from __future__ import annotations

import hashlib
import html
import logging
import re
import time
import xml.etree.ElementTree as ET
from email.utils import parsedate_to_datetime
from typing import Any
from urllib.parse import quote_plus

from ..config import settings
from ..net import SourceError, net

log = logging.getLogger("hunter.news")

RSS_FEEDS = {
    "CoinDesk": "https://www.coindesk.com/arc/outboundfeeds/rss/",
    "Cointelegraph": "https://cointelegraph.com/rss",
    "Decrypt": "https://decrypt.co/feed",
    "The Block": "https://www.theblock.co/rss.xml",
    "Bitcoin Magazine": "https://bitcoinmagazine.com/.rss/full/",
    "Solana News": "https://solana.com/news/rss.xml",
}
GOOGLE_NEWS_QUERIES = [
    "solana memecoin",
    "solana token launch",
    "pump.fun",
    "solana whale",
]
SUBREDDITS = ["solana", "SolanaMemeCoins", "CryptoCurrency", "CryptoMoonShots"]

BULLISH = {
    "surge",
    "soar",
    "rally",
    "breakout",
    "bullish",
    "pump",
    "ath",
    "record",
    "gain",
    "listing",
    "listed",
    "partnership",
    "launch",
    "approve",
    "approval",
    "adopt",
    "buy",
    "accumulate",
    "moon",
    "upgrade",
    "integrat",
    "etf",
    "inflow",
    "whale buy",
}
BEARISH = {
    "crash",
    "plunge",
    "dump",
    "bearish",
    "hack",
    "exploit",
    "rug",
    "scam",
    "lawsuit",
    "sec ",
    "drain",
    "fraud",
    "liquidat",
    "outflow",
    "delist",
    "ban",
    "warning",
    "sell-off",
    "selloff",
    "phishing",
    "stolen",
    "collapse",
}

_TAG = re.compile(r"<[^>]+>")
_TICKER = re.compile(r"\$([A-Za-z][A-Za-z0-9]{1,11})\b")
_MINT = re.compile(r"\b([1-9A-HJ-NP-Za-km-z]{32,44})\b")


def clean(text: str | None) -> str:
    return re.sub(r"\s+", " ", html.unescape(_TAG.sub(" ", text or ""))).strip()


def sentiment(text: str) -> float:
    """Keyword heuristic in [-1, 1]. Labelled as heuristic in the UI; not a prediction."""
    t = text.lower()
    b = sum(1 for w in BULLISH if w in t)
    s = sum(1 for w in BEARISH if w in t)
    return 0.0 if b + s == 0 else round((b - s) / (b + s), 2)


def make_item(
    source: str,
    kind: str,
    title: str,
    url: str,
    ts: float | None,
    body: str = "",
    extra: dict | None = None,
) -> dict[str, Any]:
    text = f"{title} {body}"
    return {
        "id": hashlib.sha1(f"{url}|{title}".encode()).hexdigest()[:16],
        "source": source,
        "kind": kind,
        "title": clean(title)[:300],
        "summary": clean(body)[:500],
        "url": url,
        "published": ts,
        "sentiment": sentiment(text),
        "tickers": sorted({m.upper() for m in _TICKER.findall(text)}),
        "mints": sorted(set(_MINT.findall(text))),
        **(extra or {}),
    }


def _ts(raw: str | None) -> float | None:
    if not raw:
        return None
    try:
        return parsedate_to_datetime(raw).timestamp()
    except (TypeError, ValueError):
        try:
            from datetime import datetime

            return datetime.fromisoformat(raw.replace("Z", "+00:00")).timestamp()
        except ValueError:
            return None


def parse_rss(xml_text: str, source: str, kind: str = "news") -> list[dict[str, Any]]:
    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError:
        return []
    items = []
    atom = "{http://www.w3.org/2005/Atom}"
    for it in root.iter("item"):
        items.append(
            make_item(
                source,
                kind,
                it.findtext("title") or "",
                it.findtext("link") or "",
                _ts(it.findtext("pubDate")),
                it.findtext("description") or "",
            )
        )
    for it in root.iter(f"{atom}entry"):
        link = it.find(f"{atom}link")
        items.append(
            make_item(
                source,
                kind,
                it.findtext(f"{atom}title") or "",
                link.get("href") if link is not None else "",
                _ts(it.findtext(f"{atom}updated")),
                it.findtext(f"{atom}summary") or "",
            )
        )
    return [i for i in items if i["title"] and i["url"]]


def parse_reddit(data: dict[str, Any], sub: str) -> list[dict[str, Any]]:
    out = []
    for c in ((data or {}).get("data") or {}).get("children") or []:
        d = c.get("data") or {}
        out.append(
            make_item(
                f"r/{sub}",
                "social",
                d.get("title", ""),
                f"https://www.reddit.com{d.get('permalink', '')}",
                d.get("created_utc"),
                d.get("selftext", ""),
                {"engagement": (d.get("score") or 0) + (d.get("num_comments") or 0)},
            )
        )
    return out


_TG_MSG = re.compile(
    r'data-post="([^"]+)".*?<div class="tgme_widget_message_text[^"]*"[^>]*>(.*?)</div>.*?<time datetime="([^"]+)"',
    re.DOTALL,
)


def parse_telegram(html_text: str, channel: str) -> list[dict[str, Any]]:
    out = []
    for post, body, when in _TG_MSG.findall(html_text or ""):
        text = clean(body)
        if text:
            out.append(
                make_item(
                    f"t.me/{channel}",
                    "social",
                    text[:140],
                    f"https://t.me/{post}",
                    _ts(when),
                    text,
                )
            )
    return out


def parse_cryptopanic(data: dict[str, Any]) -> list[dict[str, Any]]:
    out = []
    for r in (data or {}).get("results") or []:
        votes = r.get("votes") or {}
        out.append(
            make_item(
                f"CryptoPanic/{(r.get('source') or {}).get('title', '')}",
                "news",
                r.get("title", ""),
                r.get("url") or "",
                _ts(r.get("published_at")),
                "",
                {
                    "engagement": (votes.get("positive") or 0)
                    + (votes.get("important") or 0)
                },
            )
        )
    return out


async def _rss(name: str, url: str) -> list[dict[str, Any]]:
    return parse_rss(await net.get(url, source=name, ttl=240, as_text=True), name)


async def _google(q: str) -> list[dict[str, Any]]:
    url = f"https://news.google.com/rss/search?q={quote_plus(q)}&hl=en-US&gl=US&ceid=US:en"
    return parse_rss(
        await net.get(url, source="google-news", ttl=300, as_text=True),
        f"Google News: {q}",
    )


async def _reddit(sub: str) -> list[dict[str, Any]]:
    data = await net.get(
        f"https://www.reddit.com/r/{sub}/new.json",
        params={"limit": 50},
        source="reddit",
        ttl=240,
    )
    return parse_reddit(data, sub)


async def _telegram(channel: str) -> list[dict[str, Any]]:
    text = await net.get(
        f"https://t.me/s/{channel}", source="telegram", ttl=240, as_text=True
    )
    return parse_telegram(text, channel)


async def _cryptopanic() -> list[dict[str, Any]]:
    data = await net.get(
        "https://cryptopanic.com/api/developer/v2/posts/",
        params={
            "auth_token": settings.cryptopanic_key,
            "currencies": "SOL",
            "public": "true",
        },
        source="cryptopanic",
        ttl=240,
    )
    return parse_cryptopanic(data)


async def search_twitter(query: str) -> list[dict[str, Any]]:
    """X/Twitter recent search; only runs when TWITTER_BEARER_TOKEN is set (paid API)."""
    if not settings.twitter_bearer:
        return []
    data = await net.get(
        "https://api.twitter.com/2/tweets/search/recent",
        params={
            "query": f"{query} -is:retweet",
            "max_results": 50,
            "tweet.fields": "created_at,public_metrics",
        },
        headers={"Authorization": f"Bearer {settings.twitter_bearer}"},
        source="twitter",
        ttl=300,
    )
    out = []
    for t in (data or {}).get("data") or []:
        m = t.get("public_metrics") or {}
        out.append(
            make_item(
                "X",
                "social",
                t.get("text", "")[:140],
                f"https://x.com/i/status/{t['id']}",
                _ts(t.get("created_at")),
                t.get("text", ""),
                {
                    "engagement": sum(
                        m.get(k, 0)
                        for k in ("like_count", "retweet_count", "reply_count")
                    )
                },
            )
        )
    return out


async def collect_all() -> tuple[list[dict[str, Any]], dict[str, str]]:
    """Fetch every configured source concurrently. Returns (items, per-source status)."""
    import asyncio

    jobs: dict[str, Any] = {}
    for name, url in RSS_FEEDS.items():
        jobs[name] = _rss(name, url)
    for q in GOOGLE_NEWS_QUERIES:
        jobs[f"Google News: {q}"] = _google(q)
    for sub in SUBREDDITS:
        jobs[f"r/{sub}"] = _reddit(sub)
    for ch in settings.telegram_channels:
        jobs[f"t.me/{ch}"] = _telegram(ch)
    if settings.cryptopanic_key:
        jobs["CryptoPanic"] = _cryptopanic()
    if settings.twitter_bearer:
        jobs["X"] = search_twitter("solana (memecoin OR pump.fun OR $SOL)")
    results = await asyncio.gather(*jobs.values(), return_exceptions=True)
    items, status = [], {}
    for name, res in zip(jobs.keys(), results):
        if isinstance(res, Exception):
            status[name] = (
                f"error: {res}"
                if isinstance(res, SourceError)
                else f"error: {type(res).__name__}"
            )
            continue
        status[name] = f"ok ({len(res)})"
        items.extend(res)
    seen, unique = set(), []
    for it in sorted(items, key=lambda i: i["published"] or 0, reverse=True):
        if it["id"] not in seen:
            seen.add(it["id"])
            unique.append(it)
    return unique, status


def mentions_for(
    items: list[dict[str, Any]], symbol: str | None, mint: str, hours: float = 24
) -> dict[str, Any]:
    """Count real mentions of a token ($SYMBOL or its mint) in collected items."""
    cutoff = time.time() - hours * 3600
    sym = (symbol or "").upper()
    hits = []
    for it in items:
        if (it.get("published") or 0) < cutoff:
            continue
        text = f"{it['title']} {it['summary']}"
        if (
            mint in it.get("mints", [])
            or mint in text
            or (len(sym) >= 3 and sym in it.get("tickers", []))
        ):
            hits.append(it)
    return {
        "count": len(hits),
        "sources": sorted({h["source"] for h in hits}),
        "avg_sentiment": round(sum(h["sentiment"] for h in hits) / len(hits), 2)
        if hits
        else None,
        "items": [
            {"title": h["title"], "url": h["url"], "source": h["source"]}
            for h in hits[:5]
        ],
    }
