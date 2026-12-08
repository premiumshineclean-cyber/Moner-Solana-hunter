import asyncio

from hunter.engine import hunter, safety

from . import fixtures as fx
from .test_engine import offline  # noqa: F401  (pytest fixture)


def test_classic_spl_token_has_no_transfer_tax(offline):  # noqa: F811
    r = asyncio.run(hunter.inspect_token(fx.MINT))
    assert r["facts"]["sell_tax"] == 0.0
    assert r["provenance"]["sell_tax"] == "solana-rpc"


def test_every_rule_has_arabic_text():
    assert all(rule[3] in safety.AR for rule in safety.RULES)
    bad = safety.screen({"mint_revoked": False})
    assert bad["fails_ar"] == ["صلاحية السك غير ملغاة: يمكن طباعة عملات جديدة."]
