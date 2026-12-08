from email.utils import formatdate

from hunter.sources import (
    dexscreener,
    geckoterminal,
    jupiter,
    news,
    rugcheck,
    solana_rpc,
)

from . import fixtures as fx


def test_dexscreener_picks_deepest_pool_and_links():
    t = dexscreener.token_from_pairs(fx.MINT, [fx.DS_PAIR_SMALL, fx.DS_PAIR])
    assert t.pair.address == fx.POOL
    assert t.pair.liquidity_usd == 420000
    assert t.pair.buys["h1"] == 300 and t.pair.sells["h1"] == 180
    assert t.links == {
        "website": "https://popcat.example",
        "twitter": "https://x.com/popcat",
        "telegram": "https://t.me/popcat",
    }
    assert 4.9 < t.age_hours < 5.1
    assert set(t.all_pair_addresses) == {fx.POOL, fx.DS_PAIR_SMALL["pairAddress"]}


def test_dexscreener_ignores_quote_side_and_other_chains():
    other = {**fx.DS_PAIR, "chainId": "ethereum"}
    assert dexscreener.token_from_pairs(fx.MINT, [other]) is None
    assert dexscreener.token_from_pairs("SomeOtherMint", [fx.DS_PAIR]) is None


def test_geckoterminal_pool_and_trades():
    mint, pair = geckoterminal.parse_pool(fx.GT_POOL)
    assert mint == fx.MINT
    assert pair.buyers["h1"] == 210 and pair.sellers["h1"] == 120
    assert pair.liquidity_usd == 420000 and pair.created_at_ms is not None
    trades = geckoterminal.parse_trades(fx.GT_TRADES)
    assert trades[0] == {
        "wallet": fx.WHALE,
        "kind": "buy",
        "usd": 8500.5,
        "time": "2026-12-08T01:00:00Z",
        "tx": "sig1",
    }


def test_jupiter_audit_fields():
    j = jupiter.parse_token(fx.JUP_TOKEN)
    assert j["mint_disabled"] is True and j["freeze_disabled"] is True
    assert (
        j["top_holders_pct"] == 14.5
        and j["dev_pct"] == 0.8
        and j["dev_migrations"] == 2
    )


def test_rugcheck_report():
    r = rugcheck.parse_report(fx.RUGCHECK)
    assert r["creator"] == fx.DEV
    assert r["mint_authority"] is None and r["lp_locked_pct"] == 100
    assert r["insiders_pct"] == 1.2
    assert r["creator_tokens"][0]["mint"] == fx.MINT2


def test_rugcheck_missing_fields_stay_none():
    r = rugcheck.parse_report({})
    assert (
        r["lp_locked_pct"] is None
        and r["insiders_pct"] is None
        and r["creator"] is None
    )


def test_wallet_tx_buy_and_sell():
    buy = solana_rpc.parse_wallet_tx(fx.WALLET_TX_BUY, fx.WHALE)
    assert (
        buy["action"] == "buy"
        and buy["mint"] == fx.MINT
        and buy["token_amount"] == 4000
    )
    assert buy["sol_change"] == -1.0  # fee is excluded from the trade value
    sell = solana_rpc.parse_wallet_tx(fx.WALLET_TX_SELL, fx.WHALE)
    assert (
        sell["action"] == "sell"
        and sell["token_amount"] == -4000
        and sell["sol_change"] == 0.5
    )


def test_wallet_tx_failed_is_skipped():
    bad = {**fx.WALLET_TX_BUY, "meta": {**fx.WALLET_TX_BUY["meta"], "err": {"x": 1}}}
    assert solana_rpc.parse_wallet_tx(bad, fx.WHALE) is None


def test_news_parsers_and_mentions():
    rss = fx.RSS.format(date=formatdate(), mint=fx.MINT)
    items = news.parse_rss(rss, "TestFeed")
    assert len(items) == 2
    assert items[0]["tickers"] == ["POPCAT"] and fx.MINT in items[0]["mints"]
    assert items[0]["sentiment"] > 0 and items[1]["sentiment"] < 0
    assert "<p>" not in items[0]["summary"]
    reddit = news.parse_reddit(fx.REDDIT, "solana")
    assert reddit[0]["source"] == "r/solana" and reddit[0]["engagement"] == 52
    tg = news.parse_telegram(fx.TELEGRAM_HTML, "solana")
    assert (
        tg
        and tg[0]["url"] == "https://t.me/solana/123"
        and "POPCAT" in tg[0]["tickers"]
    )
    m = news.mentions_for(items + reddit, "POPCAT", fx.MINT)
    assert m["count"] == 2 and set(m["sources"]) == {"TestFeed", "r/solana"}


def test_mentions_ignore_short_symbols():
    items = [news.make_item("x", "news", "$AI is everywhere", "https://a", None)]
    items[0]["published"] = 9e12
    assert news.mentions_for(items, "AI", "mintX")["count"] == 0
