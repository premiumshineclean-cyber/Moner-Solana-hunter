"""Discord bot: slash commands for the hunter + alert channel.

Commands: /hunt /top /token /profiles /whale_add /whale_remove /whales /devs /news /status
It runs under its own application (its own token), so its commands never touch another bot's.
"""

from __future__ import annotations

import asyncio
import logging
import time

import discord
from discord import app_commands

from . import notify
from .config import settings
from .engine import hunter, whales
from .store import get_store

log = logging.getLogger("hunter.discord")


class HunterBot(discord.Client):
    def __init__(self) -> None:
        super().__init__(intents=discord.Intents.default())
        self.tree = app_commands.CommandTree(self)
        self.runner: asyncio.Task | None = None

    async def setup_hook(self) -> None:
        _register(self.tree)
        if settings.discord_guild_id:
            guild = discord.Object(id=settings.discord_guild_id)
            self.tree.copy_global_to(guild=guild)
            await self.tree.sync(guild=guild)
        else:
            await self.tree.sync()
        notify.register_embed_sink(self.post_embed)

    async def on_ready(self) -> None:
        log.info("Discord bot ready as %s", self.user)

    async def post_embed(self, embed: dict) -> None:
        if not settings.discord_channel_id:
            return
        channel = self.get_channel(
            settings.discord_channel_id
        ) or await self.fetch_channel(settings.discord_channel_id)
        await channel.send(embed=discord.Embed.from_dict(embed))


def _embed(d: dict) -> discord.Embed:
    return discord.Embed.from_dict({k: v for k, v in d.items() if v is not None})


def _register(tree: app_commands.CommandTree) -> None:
    @tree.command(
        name="hunt", description="ابدأ الصيد: فلترة آلاف عملات سولانا وترتيب الأفضل"
    )
    @app_commands.describe(profile="ملف فلاتر محفوظ (اختياري)")
    async def hunt_cmd(inter: discord.Interaction, profile: str = ""):
        await inter.response.defer(thinking=True)
        try:
            state = await hunter.run_hunt(
                trigger=f"discord:{inter.user.id}", profile_id=profile or None
            )
        except LookupError:
            await inter.followup.send("Unknown filter profile. Use /profiles to list them.")
            return
        while not state.done:
            await asyncio.sleep(3)
        if state.error:
            await inter.followup.send(f"⛔ Hunt failed: {state.error}")
            return
        results = (await get_store().hunt_results(state.id))[:5]
        c = state.counts
        head = (
            f"✅ Scanned **{c.get('universe', 0)}** tokens → **{c.get('passed_filters', 0)}** passed filters → "
            f"**{c.get('deep_checked', 0)}** deep-checked. Top {len(results)}:"
        )
        await inter.followup.send(
            head,
            embeds=[
                _embed(notify.token_embed(r, f"#{i + 1}"))
                for i, r in enumerate(results)
            ],
        )

    @tree.command(name="top", description="أفضل نتائج آخر عملية صيد")
    async def top_cmd(
        inter: discord.Interaction, count: app_commands.Range[int, 1, 10] = 5
    ):
        last = await get_store().latest_finished_hunt()
        if not last:
            await inter.response.send_message("No hunt yet. Run /hunt first.")
            return
        results = (await get_store().hunt_results(last["id"]))[:count]
        await inter.response.send_message(
            embeds=[
                _embed(notify.token_embed(r, f"#{i + 1}"))
                for i, r in enumerate(results)
            ][:10]
        )

    @tree.command(name="token", description="فحص عملة واحدة بعمق (عنوان العقد)")
    async def token_cmd(inter: discord.Interaction, mint: str):
        if not whales.valid_address(mint):
            await inter.response.send_message("Invalid Solana address.", ephemeral=True)
            return
        await inter.response.defer(thinking=True)
        r = await hunter.inspect_token(mint)
        if not r:
            await inter.followup.send("No pool or token data found for that address.")
            return
        await inter.followup.send(embed=_embed(notify.token_embed(r, "🔎")))

    @hunt_cmd.autocomplete("profile")
    async def profile_choices(inter: discord.Interaction, current: str):
        return [
            app_commands.Choice(name=p["name"][:100], value=p["id"])
            for p in await get_store().profiles()
            if current.lower() in p["name"].lower()
        ][:25]

    @tree.command(name="profiles", description="ملفات الفلاتر المحفوظة")
    async def profiles_cmd(inter: discord.Interaction):
        items = await get_store().profiles()
        if not items:
            await inter.response.send_message("No saved filter profiles yet (create them in the web app).")
            return
        lines = [
            f"{'⭐ ' if p['is_default'] else ''}**{p['name']}** `{p['id']}` · "
            + ", ".join(f"{k}={v}" for k, v in list(p["params"].items())[:6])
            for p in items
        ]
        await inter.response.send_message(
            embed=discord.Embed(title="🎛️ Filter profiles", description="\n".join(lines)[:4000])
        )

    @tree.command(name="whale_add", description="أضف محفظة حوت للتتبع")
    @app_commands.default_permissions(manage_guild=True)
    async def whale_add(inter: discord.Interaction, address: str, label: str = ""):
        if not whales.valid_address(address):
            await inter.response.send_message("Invalid Solana address.", ephemeral=True)
            return
        await get_store().add_wallet(address, label[:40], "whale", f"discord:{inter.user.id}")
        await inter.response.send_message(f"🐋 Tracking `{address}` {label}")

    @tree.command(name="whale_remove", description="أوقف تتبع محفظة")
    @app_commands.default_permissions(manage_guild=True)
    async def whale_remove(inter: discord.Interaction, address: str):
        ok = await get_store().remove_wallet(address)
        await inter.response.send_message("Removed." if ok else "Not tracked.")

    @tree.command(name="whales", description="آخر حركات الحيتان المتتبعة")
    async def whales_cmd(inter: discord.Interaction):
        ev = await get_store().wallet_events(limit=10)
        if not ev:
            await inter.response.send_message(
                "No whale moves recorded yet. Add wallets with /whale_add."
            )
            return
        lines = [
            f"{'🟢' if e['action'] == 'buy' else '🔴'} `{e['wallet'][:6]}` {e['action']} "
            f"[{e.get('mint', '')[:6]}](https://dexscreener.com/solana/{e.get('mint')}) "
            f"<t:{int(e.get('time') or time.time())}:R>"
            for e in ev
        ]
        await inter.response.send_message(
            embed=discord.Embed(title="🐋 Whale moves", description="\n".join(lines))
        )

    @tree.command(
        name="devs", description="المطورون الناجحون (أطلقوا عملات وصلت لقيمة كبيرة)"
    )
    async def devs_cmd(inter: discord.Interaction):
        devs = await get_store().devs(limit=10)
        if not devs:
            await inter.response.send_message(
                "No proven developers learned yet; they are learned during hunts."
            )
            return
        lines = [
            f"`{d['address'][:8]}…` best **{d.get('best_symbol') or d.get('best_mint', '')[:6]}** "
            f"{notify._usd(d.get('best_mcap'))} · {d.get('successes')} wins / {d.get('launches')} launches"
            for d in devs
        ]
        await inter.response.send_message(
            embed=discord.Embed(title="🏆 Proven devs", description="\n".join(lines))
        )

    @tree.command(
        name="news", description="آخر الأخبار والمنشورات عن سولانا والميم كوينز"
    )
    async def news_cmd(inter: discord.Interaction, query: str = ""):
        items = await get_store().news(limit=10, query=query or None, hours=48)
        if not items:
            await inter.response.send_message("No news collected yet.")
            return
        lines = [f"[{i['title'][:90]}]({i['url']}) — {i['source']}" for i in items]
        await inter.response.send_message(
            embed=discord.Embed(title="📰 News", description="\n".join(lines)[:4000])
        )

    @tree.command(name="status", description="حالة البوت ومصادر البيانات")
    async def status_cmd(inter: discord.Interaction):
        st = hunter.current()
        hunts = await get_store().hunts(1)
        msg = f"Current: {st.stage if st else 'idle'} {int((st.progress if st else 0) * 100)}%\n"
        if hunts:
            h = hunts[0]
            msg += (
                f"Last hunt `{h['id']}` {h['status']} · {h['stats'].get('counts', {})}"
            )
        await inter.response.send_message(msg[:1900])


async def start_bot() -> HunterBot | None:
    if not (settings.discord_bot_enabled and settings.discord_token):
        log.info("Discord bot disabled (no DISCORD_BOT_TOKEN)")
        return None
    bot = HunterBot()
    bot.runner = asyncio.create_task(_run(bot))  # keep a reference so the task is not collected
    return bot


async def _run(bot: HunterBot) -> None:
    try:
        await bot.start(settings.discord_token)
    except discord.LoginFailure:
        log.error("Discord login failed: check DISCORD_BOT_TOKEN")
    except Exception:
        log.exception("Discord bot stopped")
