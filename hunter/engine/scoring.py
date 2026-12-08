"""Turns collected evidence into safety facts, a 0-100 score and readable reasons.

Each reason states the number it is based on and the source it came from, so a
user can check it. Missing evidence lowers confidence; it is never invented.
"""

from __future__ import annotations

import math
from typing import Any

from . import safety
from .models import Token

SPL_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
PUMP_DEXES = {"pumpfun", "pump-fun", "pumpfun-amm"}


def _first(*values):
    for v in values:
        if v is not None:
            return v
    return None


def build_facts(tok: Token, ev: dict[str, Any]) -> dict[str, Any]:
    """Merge evidence into the fields the safety screen reads, keeping provenance."""
    jup = tok.jupiter or {}
    rc = ev.get("rugcheck") or {}
    mi = ev.get("mint") or {}
    hol = ev.get("holders") or {}
    dev = ev.get("dev") or {}
    pair = tok.pair
    prov: dict[str, str] = {}

    def pick(name: str, options: list[tuple[str, Any]]):
        for src, val in options:
            if val is not None:
                prov[name] = src
                return val
        return None

    mint_revoked = pick(
        "mint_revoked",
        [
            ("solana-rpc", (mi.get("mint_authority") is None) if mi else None),
            ("rugcheck", (rc.get("mint_authority") is None) if rc else None),
            ("jupiter", jup.get("mint_disabled")),
        ],
    )
    freeze_revoked = pick(
        "freeze_revoked",
        [
            ("solana-rpc", (mi.get("freeze_authority") is None) if mi else None),
            ("rugcheck", (rc.get("freeze_authority") is None) if rc else None),
            ("jupiter", jup.get("freeze_disabled")),
        ],
    )
    lp_locked = rc.get("lp_locked_pct")
    on_curve = bool(pair and (pair.dex or "").lower() in PUMP_DEXES)
    lp_ok = pick(
        "lp_burned_or_locked",
        [
            ("pump.fun bonding curve", True if on_curve else None),
            ("rugcheck", (lp_locked >= 90) if lp_locked is not None else None),
        ],
    )
    top10 = pick(
        "top10_pct",
        [("solana-rpc", hol.get("top10_pct")), ("jupiter", jup.get("top_holders_pct"))],
    )
    max_single = pick(
        "max_single_holder_pct", [("solana-rpc", hol.get("max_single_pct"))]
    )
    supply = rc.get("supply")
    dev_pct_rc = (
        (rc.get("creator_balance") / supply * 100)
        if rc.get("creator_balance") is not None and supply
        else None
    )
    dev_pct = pick(
        "dev_pct", [("jupiter", jup.get("dev_pct")), ("rugcheck", dev_pct_rc)]
    )
    fee_rpc = (
        (mi.get("token2022_transfer_fee_bps") / 100)
        if mi.get("token2022_transfer_fee_bps") is not None
        else None
    )
    if fee_rpc is None and mi.get("program") == SPL_TOKEN_PROGRAM:
        fee_rpc = 0.0  # the classic SPL Token program has no transfer-fee feature
    sell_tax = pick(
        "sell_tax", [("solana-rpc", fee_rpc), ("rugcheck", rc.get("transfer_fee_pct"))]
    )
    holders = pick(
        "holders",
        [("jupiter", jup.get("holders")), ("rugcheck", rc.get("total_holders"))],
    )

    facts = {
        "mint_revoked": mint_revoked,
        "freeze_revoked": freeze_revoked,
        "lp_burned_or_locked": lp_ok,
        "lp_locked_pct": lp_locked,
        "rugged": rc.get("rugged"),
        "sell_tax": sell_tax,
        "permanent_delegate": mi.get("permanent_delegate"),
        "top10_pct": top10,
        "max_single_holder_pct": max_single,
        "dev_pct": dev_pct,
        "insiders_pct": rc.get("insiders_pct"),
        "dev_prev_rugs": dev.get("dead_launches"),
        "dev_launch_count": dev.get("launches"),
        "liquidity_usd": pair.liquidity_usd if pair else None,
        "market_cap_usd": _first(pair.mcap_usd, pair.fdv_usd) if pair else None,
        "volume_24h_usd": pair.volume.get("h24") if pair else None,
        "age_hours": tok.age_hours,
        "holders": holders,
        "has_socials": bool(tok.links) if (tok.links or pair) else None,
        "rugcheck_danger": sum(
            1 for r in rc.get("risks") or [] if r.get("level") == "danger"
        )
        if rc
        else None,
    }
    facts["_provenance"] = prov
    return facts


def _log_scale(value: float | None, lo: float, hi: float, points: float) -> float:
    if not value or value <= lo:
        return 0.0
    return min(points, points * math.log(value / lo) / math.log(hi / lo))


def score(
    tok: Token, ev: dict[str, Any], facts: dict[str, Any], screen: dict[str, Any]
) -> dict[str, Any]:
    pair = tok.pair
    parts: dict[str, dict[str, Any]] = {}

    # 1) Safety (35)
    v = screen["verdict"]
    if v == safety.VERDICT_PASSED:
        s = 35.0
    elif v == safety.VERDICT_CAUTION:
        s = max(15.0, 35 - 5 * len(screen["warnings"]))
    elif v == safety.VERDICT_INCOMPLETE:
        s = max(5.0, 20 - 4 * len(screen["unknown"]) - 3 * len(screen["warnings"]))
    else:
        s = 0.0
    parts["safety"] = {
        "points": s,
        "max": 35,
        "reasons": screen["fails"] + screen["warnings"]
        or (
            [f"Unknown: {', '.join(screen['unknown'])}"]
            if screen["unknown"]
            else ["All hard checks passed."]
        ),
    }

    # 2) Liquidity & structure (15)
    liq = pair.liquidity_usd if pair else None
    mc = facts.get("market_cap_usd")
    s = _log_scale(liq, 10_000, 500_000, 11)
    reasons = [f"Liquidity ${liq:,.0f} ({pair.source})" if liq else "Liquidity unknown"]
    if liq and mc:
        ratio = liq / mc * 100
        reasons.append(f"Liquidity/MCap {ratio:.1f}%")
        if 5 <= ratio <= 60:
            s += 4
        elif ratio < 2:
            s -= 3
    parts["liquidity"] = {
        "points": max(0.0, min(15.0, s)),
        "max": 15,
        "reasons": reasons,
    }

    # 3) Momentum (20)
    s, reasons = 0.0, []
    if pair:
        b1, s1 = pair.buys.get("h1"), pair.sells.get("h1")
        if b1 is not None and s1 is not None and b1 + s1 > 0:
            ratio = b1 / max(1, s1)
            reasons.append(f"1h buys/sells {b1}/{s1}")
            s += (
                7
                if ratio >= 1.5
                else 5
                if ratio >= 1.15
                else 2.5
                if ratio >= 0.9
                else 0
            )
        ub, us = pair.buyers.get("h1"), pair.sellers.get("h1")
        if ub is not None:
            reasons.append(f"1h unique buyers {ub} / sellers {us}")
            s += min(4.0, ub / 50)
        v1, v24 = pair.volume.get("h1"), pair.volume.get("h24")
        if v1 and v24:
            accel = v1 / (v24 / 24)
            reasons.append(f"1h volume ${v1:,.0f} = {accel:.1f}× hourly avg")
            s += 5 if accel >= 2 else 3 if accel >= 1.2 else 1 if accel >= 0.8 else 0
        ch1 = pair.price_change.get("h1")
        if ch1 is not None:
            reasons.append(f"1h price {ch1:+.1f}%")
            if 0 < ch1 <= 80:
                s += 4
            elif ch1 > 300:
                s -= 3
                reasons.append("Vertical move: do not chase the green candle")
    parts["momentum"] = {
        "points": max(0.0, min(20.0, s)),
        "max": 20,
        "reasons": reasons or ["No trade data"],
    }

    # 4) Smart money / whales (15)
    s, reasons = 0.0, []
    wt = ev.get("whale_trades")
    if wt:
        buys = [t for t in wt if t["kind"] == "buy"]
        sells = [t for t in wt if t["kind"] == "sell"]
        bu, su = sum(t["usd"] or 0 for t in buys), sum(t["usd"] or 0 for t in sells)
        wallets = {t["wallet"] for t in buys}
        reasons.append(
            f"Large trades: {len(buys)} buys ${bu:,.0f} vs {len(sells)} sells ${su:,.0f} (geckoterminal)"
        )
        if bu > su:
            s += min(8.0, 8 * (bu - su) / max(bu, 1) + len(wallets) * 0.5)
        s += min(3.0, len(wallets) * 0.6)
    elif wt is not None:
        reasons.append("No large trades in recent history")
    watched = ev.get("watched_buyers") or []
    if watched:
        s += min(6.0, 3 * len(watched))
        reasons.append(f"Tracked wallets bought: {', '.join(watched[:3])}")
    parts["whales"] = {
        "points": max(0.0, min(15.0, s)),
        "max": 15,
        "reasons": reasons or ["Whale data unavailable"],
    }

    # 5) Social & news (10)
    s, reasons = 0.0, []
    m = ev.get("mentions") or {}
    if m.get("count"):
        s += min(5.0, m["count"] * 1.0) + min(2.0, len(m.get("sources", [])) * 0.5)
        reasons.append(
            f"{m['count']} mentions in {len(m.get('sources', []))} sources (24h)"
        )
        if m.get("avg_sentiment") is not None:
            s += (
                1
                if m["avg_sentiment"] > 0.2
                else -1
                if m["avg_sentiment"] < -0.2
                else 0
            )
    if tok.links:
        s += min(2.0, 0.7 * len(tok.links))
        reasons.append("Links: " + ", ".join(sorted(tok.links)))
    org = (tok.jupiter or {}).get("organic_score")
    if org is not None:
        reasons.append(f"Jupiter organic score {org:.0f}")
        s += 2 if org >= 70 else 1 if org >= 40 else -1 if org < 15 else 0
    parts["social"] = {
        "points": max(0.0, min(10.0, s)),
        "max": 10,
        "reasons": reasons or ["No social signal"],
    }

    # 6) Developer reputation (5, plus proven-dev bonus up to +10)
    s, bonus, reasons = 2.5, 0.0, []
    dev = ev.get("dev") or {}
    if dev.get("address"):
        reasons.append(
            f"Dev {dev['address'][:6]}…: {dev.get('launches', '?')} launches"
        )
        if dev.get("successes"):
            bonus = min(10.0, 5 + 2.5 * dev["successes"])
            best = dev.get("best_mcap")
            reasons.append(
                f"PROVEN DEV: {dev['successes']} earlier token(s) reached ≥ success threshold"
                + (f" (best ${best:,.0f})" if best else "")
            )
            s = 5
        if dev.get("migrations"):
            reasons.append(f"{dev['migrations']} earlier launches graduated (jupiter)")
            s = 5
        if dev.get("dead_launches"):
            s = 0
            reasons.append(f"{dev['dead_launches']} earlier launches are dead")
    else:
        reasons.append("Creator unknown")
    parts["dev"] = {"points": s, "max": 5, "bonus": bonus, "reasons": reasons}

    total = sum(p["points"] for p in parts.values()) + bonus
    if v == safety.VERDICT_AVOID:
        total = min(total, 20.0)
    confidence = 1 - len(screen["unknown"]) / len(safety.REQUIRED)
    return {
        "score": round(min(100.0, total), 1),
        "parts": parts,
        "confidence": round(confidence, 2),
    }


def flags(tok: Token, facts: dict[str, Any], ev: dict[str, Any]) -> list[str]:
    f = []
    if (ev.get("dev") or {}).get("successes"):
        f.append("proven-dev")
    if ev.get("watched_buyers"):
        f.append("tracked-wallet-buy")
    wt = ev.get("whale_trades") or []
    if sum(1 for t in wt if t["kind"] == "buy") >= 3:
        f.append("whale-accumulation")
    if (ev.get("mentions") or {}).get("count", 0) >= 3:
        f.append("trending-news")
    if tok.boosts:
        f.append("paid-boost")
    if tok.pair and (tok.pair.dex or "").lower() in PUMP_DEXES:
        f.append("bonding-curve")
    if facts.get("age_hours") is not None and facts["age_hours"] < 24:
        f.append("new<24h")
    if (tok.jupiter or {}).get("verified"):
        f.append("jupiter-verified")
    return f
