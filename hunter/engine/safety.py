"""Hard safety screen. Rules and thresholds are the consensus distilled by the
meme-coin-hunter skill (≈290 trading videos). A missing field is "unknown",
never "passed".
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

Rule = tuple[str, Callable[[Any], bool], str, str]

RULES: list[Rule] = [
    (
        "honeypot",
        lambda v: v is True,
        "FAIL",
        "Honeypot: buys work but sells are blocked.",
    ),
    (
        "mint_revoked",
        lambda v: v is False,
        "FAIL",
        "Mint authority not revoked: supply can be printed.",
    ),
    (
        "freeze_revoked",
        lambda v: v is False,
        "FAIL",
        "Freeze authority not revoked: your tokens can be frozen.",
    ),
    (
        "lp_burned_or_locked",
        lambda v: v is False,
        "FAIL",
        "Liquidity not burned/locked: it can be pulled (rug).",
    ),
    ("rugged", lambda v: v is True, "FAIL", "RugCheck marks this token as rugged."),
    ("sell_tax", lambda v: v > 10, "FAIL", "Transfer/sell tax above 10%."),
    (
        "permanent_delegate",
        lambda v: bool(v),
        "FAIL",
        "Token-2022 permanent delegate: someone can move your tokens.",
    ),
    (
        "max_single_holder_pct",
        lambda v: v >= 10,
        "FAIL",
        "One wallet (not the pool) holds 10%+ of supply.",
    ),
    (
        "max_single_holder_pct",
        lambda v: 5 <= v < 10,
        "WARN",
        "One wallet holds 5-10% of supply.",
    ),
    (
        "top10_pct",
        lambda v: v > 30,
        "FAIL",
        "Top 10 holders own more than 30% (strict filters use 15-25%).",
    ),
    ("top10_pct", lambda v: 20 < v <= 30, "WARN", "Top 10 holders own 20-30%."),
    (
        "dev_pct",
        lambda v: v > 8,
        "FAIL",
        "Developer holds more than 8% (common cap is 5%).",
    ),
    ("dev_pct", lambda v: 5 < v <= 8, "WARN", "Developer holds 5-8%."),
    ("insiders_pct", lambda v: v > 20, "FAIL", "Insider wallets hold more than 20%."),
    ("insiders_pct", lambda v: 10 < v <= 20, "WARN", "Insider wallets hold 10-20%."),
    (
        "dev_prev_rugs",
        lambda v: v > 0,
        "FAIL",
        "Developer has earlier dead or rugged launches.",
    ),
    (
        "dev_launch_count",
        lambda v: v >= 5,
        "WARN",
        "Serial launcher: developer created 5+ tokens.",
    ),
    (
        "liquidity_usd",
        lambda v: v < 20000,
        "WARN",
        "Liquidity under $20K (safer filters use $50K+).",
    ),
    ("holders", lambda v: v < 100, "WARN", "Fewer than 100 holders."),
    ("has_socials", lambda v: v is False, "WARN", "No website, X or Telegram."),
    (
        "rugcheck_danger",
        lambda v: v > 0,
        "WARN",
        "RugCheck reports danger-level risks.",
    ),
]

REQUIRED = [
    "mint_revoked",
    "freeze_revoked",
    "lp_burned_or_locked",
    "top10_pct",
    "max_single_holder_pct",
]

VERDICT_AVOID = "AVOID"
VERDICT_INCOMPLETE = "INCOMPLETE"
VERDICT_CAUTION = "CAUTION"
VERDICT_PASSED = "PASSED"


AR = {
    "Honeypot: buys work but sells are blocked.": "Honeypot: الشراء يعمل لكن البيع محظور.",
    "Mint authority not revoked: supply can be printed.": "صلاحية السك غير ملغاة: يمكن طباعة عملات جديدة.",
    "Freeze authority not revoked: your tokens can be frozen.": "صلاحية التجميد غير ملغاة: يمكن تجميد عملاتك.",
    "Liquidity not burned/locked: it can be pulled (rug).": "السيولة غير محروقة/مقفولة: يمكن سحبها (Rug).",
    "RugCheck marks this token as rugged.": "RugCheck يصنّف هذه العملة كمسحوبة (Rugged).",
    "Transfer/sell tax above 10%.": "ضريبة التحويل/البيع أعلى من 10%.",
    "Token-2022 permanent delegate: someone can move your tokens.": "Token-2022 permanent delegate: جهة ما تستطيع نقل عملاتك.",
    "One wallet (not the pool) holds 10%+ of supply.": "محفظة واحدة (غير مجمع السيولة) تملك 10% أو أكثر من المعروض.",
    "One wallet holds 5-10% of supply.": "محفظة واحدة تملك 5-10% من المعروض.",
    "Top 10 holders own more than 30% (strict filters use 15-25%).": "أعلى 10 حاملين يملكون أكثر من 30% (الفلاتر المتشددة 15-25%).",
    "Top 10 holders own 20-30%.": "أعلى 10 حاملين يملكون 20-30%.",
    "Developer holds more than 8% (common cap is 5%).": "المطوّر يملك أكثر من 8% (الحد الشائع 5%).",
    "Developer holds 5-8%.": "المطوّر يملك 5-8%.",
    "Insider wallets hold more than 20%.": "محافظ المطّلعين تملك أكثر من 20%.",
    "Insider wallets hold 10-20%.": "محافظ المطّلعين تملك 10-20%.",
    "Developer has earlier dead or rugged launches.": "للمطوّر إطلاقات سابقة ميتة أو مسحوبة.",
    "Serial launcher: developer created 5+ tokens.": "مُطلِق متسلسل: المطوّر أنشأ 5 عملات أو أكثر.",
    "Liquidity under $20K (safer filters use $50K+).": "السيولة أقل من 20 ألف دولار (الفلاتر الأكثر أمانًا 50 ألف+).",
    "Fewer than 100 holders.": "أقل من 100 حامل.",
    "No website, X or Telegram.": "لا موقع ولا حساب X ولا تيليجرام.",
    "RugCheck reports danger-level risks.": "RugCheck يبلّغ عن مخاطر بمستوى خطر.",
    "24h volume is over 3× market cap: check for wash trading or bots.": "حجم 24 ساعة أكبر من 3 أضعاف القيمة السوقية: تحقق من التداول الوهمي أو البوتات.",
    "Younger than 7 days: most rugs happen in the first week.": "عمرها أقل من 7 أيام: أغلب عمليات السحب تحدث في الأسبوع الأول.",
}


def to_ar(items: list[str]) -> list[str]:
    return [AR.get(x, x) for x in items]


def screen(f: dict[str, Any]) -> dict[str, Any]:
    fails, warns = [], []
    for field, test, level, reason in RULES:
        value = f.get(field)
        if value is None:
            continue
        try:
            hit = test(value)
        except TypeError:
            continue
        if hit:
            (fails if level == "FAIL" else warns).append(reason)
    unknown = [k for k in REQUIRED if f.get(k) is None]
    notes = []
    mc, vol = f.get("market_cap_usd"), f.get("volume_24h_usd")
    if mc and vol and vol > mc * 3:
        notes.append(
            "24h volume is over 3× market cap: check for wash trading or bots."
        )
    age = f.get("age_hours")
    if age is not None and age < 24 * 7:
        notes.append("Younger than 7 days: most rugs happen in the first week.")
    if fails:
        verdict = VERDICT_AVOID
    elif unknown:
        verdict = VERDICT_INCOMPLETE
    elif warns:
        verdict = VERDICT_CAUTION
    else:
        verdict = VERDICT_PASSED
    return {"verdict": verdict, "fails": fails, "warnings": warns, "unknown": unknown, "notes": notes,
            "fails_ar": to_ar(fails), "warnings_ar": to_ar(warns), "notes_ar": to_ar(notes)}
