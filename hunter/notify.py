"""Alerts to Discord (webhook and/or bot channel) and Telegram."""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable
from typing import Any

from .config import settings
from .net import SourceError, net
from .store import get_store

log = logging.getLogger("hunter.notify")

VERDICT_COLOR = {
    "PASSED": 0x22C55E,
    "CAUTION": 0xF59E0B,
    "INCOMPLETE": 0x64748B,
    "AVOID": 0xEF4444,
}
VERDICT_AR = {
    "PASSED": "اجتازت الفحص الأمني",
    "CAUTION": "حذر – حجم صغير فقط",
    "INCOMPLETE": "بيانات ناقصة",
    "AVOID": "تجنّب",
}

# extra sinks registered at runtime (the Discord bot registers itself here)
_embed_sinks: list[Callable[[dict[str, Any]], Awaitable[None]]] = []


def register_embed_sink(fn: Callable[[dict[str, Any]], Awaitable[None]]) -> None:
    _embed_sinks.append(fn)


def _usd(v: float | None) -> str:
    if v is None:
        return "—"
    if v >= 1e9:
        return f"${v / 1e9:.2f}B"
    if v >= 1e6:
        return f"${v / 1e6:.2f}M"
    if v >= 1e3:
        return f"${v / 1e3:.1f}K"
    return f"${v:,.0f}"


def token_embed(r: dict[str, Any], title_prefix: str = "🎯") -> dict[str, Any]:
    pair = r.get("pair") or {}
    f = r.get("facts") or {}
    w = r.get("whales") or {}
    mcap = _usd(pair.get("mcap_usd") or pair.get("fdv_usd"))
    liq = _usd(pair.get("liquidity_usd"))
    vol = _usd((pair.get("volume") or {}).get("h24"))
    ch1 = (pair.get("price_change") or {}).get("h1")
    b1, s1 = (pair.get("buys") or {}).get("h1"), (pair.get("sells") or {}).get("h1")
    lines = [
        f"**Score:** {r['score']}/100 · **{r['verdict']}** ({VERDICT_AR.get(r['verdict'], '')}) · conf {r.get('confidence')}",
        f"**MCap:** {mcap} · **Liq:** {liq} · **Vol 24h:** {vol}",
        f"**1h:** {ch1}% · buys/sells {b1}/{s1}",
        f"**Top10:** {f.get('top10_pct')}% · **Mint/Freeze revoked:** {f.get('mint_revoked')}/{f.get('freeze_revoked')}"
        + f" · **LP locked:** {f.get('lp_locked_pct')}",
        f"**Whales:** {w.get('buys', 0)} buys {_usd(w.get('buy_usd'))} / {w.get('sells', 0)} sells {_usd(w.get('sell_usd'))}",
    ]
    if r.get("flags"):
        lines.append("**Flags:** " + ", ".join(r["flags"]))
    if r.get("fails"):
        lines.append("⛔ " + " | ".join(r["fails"][:3]))
    elif r.get("warnings"):
        lines.append("⚠️ " + " | ".join(r["warnings"][:3]))
    ex = r.get("explore") or {}
    lines.append(
        f"[DexScreener]({ex.get('dexscreener')}) · [RugCheck]({ex.get('rugcheck')}) · "
        f"[Solscan]({ex.get('solscan')}) · [Bubblemaps]({ex.get('bubblemaps')})"
    )
    lines.append(f"`{r['mint']}`")
    lines.append("_Not financial advice. فحص آلي وليس نصيحة مالية._")
    return {
        "title": f"{title_prefix} {r.get('symbol') or '?'} — {r.get('name') or ''}"[
            :250
        ],
        "url": ex.get("dexscreener"),
        "description": "\n".join(lines)[:4000],
        "color": VERDICT_COLOR.get(r["verdict"], 0x64748B),
        "thumbnail": {"url": r["icon"]} if r.get("icon") else None,
    }


async def send_embed(embed: dict[str, Any], content: str | None = None) -> None:
    embed = {k: v for k, v in embed.items() if v is not None}
    if settings.discord_webhook_url:
        try:
            await net.post(
                settings.discord_webhook_url,
                json={"content": content, "embeds": [embed]},
                source="discord-webhook",
                retries=1,
                as_text=True,
            )
        except SourceError as exc:
            log.warning("discord webhook failed: %s", exc)
    for sink in _embed_sinks:
        try:
            await sink(embed)
        except Exception:
            log.exception("embed sink failed")
    if settings.telegram_bot_token and settings.telegram_chat_id:
        text = f"<b>{embed.get('title', '')}</b>\n" + (
            embed.get("description") or ""
        ).replace("**", "")
        try:
            await net.post(
                f"https://api.telegram.org/bot{settings.telegram_bot_token}/sendMessage",
                json={
                    "chat_id": settings.telegram_chat_id,
                    "text": text[:4000],
                    "parse_mode": "HTML",
                    "disable_web_page_preview": True,
                },
                source="telegram-bot",
                retries=1,
            )
        except SourceError as exc:
            log.warning("telegram send failed: %s", exc)


async def alert_hunt(results: list[dict[str, Any]], state: Any) -> None:
    store = get_store()
    picks = [
        r
        for r in results
        if r["score"] >= settings.alert_min_score
        and r["verdict"] in ("PASSED", "CAUTION")
    ]
    sent = 0
    for r in picks[:5]:
        if await store.should_alert(r["mint"], r["score"]):
            await send_embed(token_embed(r))
            await store.add_notification(
                "hunt",
                f"{r.get('symbol') or r['mint'][:6]} · {r['score']:.0f}/100 · {r['verdict']}",
                {"mint": r["mint"], "score": r["score"], "verdict": r["verdict"], "hunt_id": state.id},
            )
            sent += 1
    log.info("hunt %s: %d alerts sent", state.id, sent)


async def alert_whale(e: dict[str, Any]) -> None:
    icon = "🟢" if e["action"] == "buy" else "🔴"
    who = e.get("label") or e["wallet"][:6]
    desc = (
        f"**{who}** {e['action'].upper()} **{e.get('symbol') or e.get('mint', '')[:6]}**\n"
        f"Amount: {e.get('token_amount')} · SOL change: {e.get('sol_change')} · ≈ {_usd(e.get('usd_value'))}\n"
        f"[Tx](https://solscan.io/tx/{e.get('signature')}) · [Wallet](https://solscan.io/account/{e['wallet']}) · "
        f"[Chart](https://dexscreener.com/solana/{e.get('mint')})"
    )
    await get_store().add_notification(
        "whale",
        f"{who} {e['action'].upper()} {e.get('symbol') or (e.get('mint') or '')[:6]}",
        {k: e.get(k) for k in ("wallet", "mint", "action", "signature", "usd_value", "sol_change", "via")},
    )
    await send_embed(
        {
            "title": f"{icon} Whale move — حركة حوت",
            "description": desc,
            "color": 0x22C55E if e["action"] == "buy" else 0xEF4444,
        }
    )
