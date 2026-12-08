"""Payloads shaped like the real provider responses (trimmed)."""

import time

MINT = "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr"
MINT2 = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"
POOL = "8sLbNZoA1cfnvMJLPfp98ZLAnFSYCFApfJKMbiXNLwxj"
DEV = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM"
WHALE = "5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9"

now_ms = int(time.time() * 1000)

DS_PAIR = {
    "chainId": "solana",
    "dexId": "raydium",
    "url": f"https://dexscreener.com/solana/{POOL.lower()}",
    "pairAddress": POOL,
    "baseToken": {"address": MINT, "name": "Popcat", "symbol": "POPCAT"},
    "quoteToken": {
        "address": "So11111111111111111111111111111111111111112",
        "name": "Wrapped SOL",
        "symbol": "SOL",
    },
    "priceNative": "0.0012",
    "priceUsd": "0.25",
    "txns": {
        "m5": {"buys": 20, "sells": 10},
        "h1": {"buys": 300, "sells": 180},
        "h6": {"buys": 1500, "sells": 1200},
        "h24": {"buys": 6000, "sells": 5000},
    },
    "volume": {"h24": 2400000, "h6": 700000, "h1": 260000, "m5": 20000},
    "priceChange": {"m5": 0.5, "h1": 12.3, "h6": 20.1, "h24": 35.0},
    "liquidity": {"usd": 420000, "base": 800000, "quote": 1100},
    "fdv": 2500000,
    "marketCap": 2500000,
    "pairCreatedAt": now_ms - 5 * 3600 * 1000,
    "info": {
        "imageUrl": "https://cdn.dexscreener.com/x.png",
        "websites": [{"label": "Website", "url": "https://popcat.example"}],
        "socials": [
            {"type": "twitter", "url": "https://x.com/popcat"},
            {"type": "telegram", "url": "https://t.me/popcat"},
        ],
    },
    "boosts": {"active": 0},
}
DS_PAIR_SMALL = {
    **DS_PAIR,
    "pairAddress": "Small111111111111111111111111111111111111111",
    "liquidity": {"usd": 900},
}

GT_POOL = {
    "id": f"solana_{POOL}",
    "type": "pool",
    "attributes": {
        "address": POOL,
        "name": "POPCAT / SOL",
        "base_token_price_usd": "0.25",
        "fdv_usd": "2500000",
        "market_cap_usd": "2500000",
        "pool_created_at": "2026-12-07T20:00:00Z",
        "reserve_in_usd": "420000",
        "price_change_percentage": {
            "m5": "0.5",
            "h1": "12.3",
            "h6": "20.1",
            "h24": "35",
        },
        "transactions": {
            "m5": {"buys": 20, "sells": 10, "buyers": 15, "sellers": 8},
            "h1": {"buys": 300, "sells": 180, "buyers": 210, "sellers": 120},
            "h6": {"buys": 1500, "sells": 1200, "buyers": 800, "sellers": 600},
            "h24": {"buys": 6000, "sells": 5000, "buyers": 2500, "sellers": 2100},
        },
        "volume_usd": {"m5": "20000", "h1": "260000", "h6": "700000", "h24": "2400000"},
    },
    "relationships": {
        "base_token": {"data": {"id": f"solana_{MINT}", "type": "token"}},
        "quote_token": {
            "data": {"id": "solana_So11111111111111111111111111111111111111112"}
        },
        "dex": {"data": {"id": "raydium", "type": "dex"}},
    },
}

GT_TRADES = {
    "data": [
        {
            "id": "t1",
            "type": "trade",
            "attributes": {
                "tx_from_address": WHALE,
                "kind": "buy",
                "volume_in_usd": "8500.5",
                "block_timestamp": "2026-12-08T01:00:00Z",
                "tx_hash": "sig1",
            },
        },
        {
            "id": "t2",
            "type": "trade",
            "attributes": {
                "tx_from_address": "Other1111111111111111111111111111111111111",
                "kind": "buy",
                "volume_in_usd": "4100",
                "block_timestamp": "2026-12-08T00:58:00Z",
                "tx_hash": "sig2",
            },
        },
        {
            "id": "t3",
            "type": "trade",
            "attributes": {
                "tx_from_address": "Seller11111111111111111111111111111111111",
                "kind": "sell",
                "volume_in_usd": "3200",
                "block_timestamp": "2026-12-08T00:50:00Z",
                "tx_hash": "sig3",
            },
        },
    ]
}

JUP_TOKEN = {
    "id": MINT,
    "name": "Popcat",
    "symbol": "POPCAT",
    "icon": "https://img.example/p.png",
    "decimals": 9,
    "holderCount": 4200,
    "organicScore": 78.2,
    "organicScoreLabel": "high",
    "isVerified": True,
    "audit": {
        "mintAuthorityDisabled": True,
        "freezeAuthorityDisabled": True,
        "topHoldersPercentage": 14.5,
        "devBalancePercentage": 0.8,
        "devMigrations": 2,
    },
    "dev": DEV,
    "mcap": 2500000,
    "liquidity": 420000,
    "twitter": "https://x.com/popcat",
}

RUGCHECK = {
    "mint": MINT,
    "creator": DEV,
    "creatorBalance": 1000,
    "token": {
        "mintAuthority": None,
        "freezeAuthority": None,
        "supply": 1000000000,
        "decimals": 9,
    },
    "markets": [{"pubkey": POOL, "lp": {"lpLockedPct": 100}}],
    "topHolders": [
        {
            "address": "acc1",
            "owner": "Holder111111111111111111111111111111111111",
            "pct": 3.1,
            "insider": False,
        },
        {
            "address": "acc2",
            "owner": "Insider11111111111111111111111111111111111",
            "pct": 1.2,
            "insider": True,
        },
    ],
    "risks": [
        {
            "name": "Low amount of LP Providers",
            "level": "warn",
            "description": "Only a few users",
            "score": 400,
        }
    ],
    "score_normalised": 5,
    "rugged": False,
    "totalHolders": 4100,
    "creatorTokens": [
        {"mint": MINT2, "marketCap": 1500000, "createdAt": "2026-10-01T00:00:00Z"}
    ],
}

RPC_MINT = {
    "jsonrpc": "2.0",
    "id": 1,
    "result": {
        "value": {
            "owner": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
            "data": {
                "parsed": {
                    "type": "mint",
                    "info": {
                        "mintAuthority": None,
                        "freezeAuthority": None,
                        "supply": "1000000000000000000",
                        "decimals": 9,
                    },
                }
            },
        }
    },
}
RPC_LARGEST = {
    "jsonrpc": "2.0",
    "id": 2,
    "result": {
        "value": [
            {
                "address": "vault1",
                "uiAmount": 300_000_000.0,
            },  # pool vault (owned by pool)
            {"address": "acc1", "uiAmount": 31_000_000.0},
            {"address": "acc2", "uiAmount": 12_000_000.0},
            {"address": "acc3", "uiAmount": 9_000_000.0},
        ]
    },
}
RPC_SUPPLY = {
    "jsonrpc": "2.0",
    "id": 3,
    "result": {"value": {"uiAmount": 1_000_000_000.0}},
}
RPC_MULTI = {
    "jsonrpc": "2.0",
    "id": 4,
    "result": {
        "value": [
            {"data": {"parsed": {"info": {"owner": POOL}}}},
            {
                "data": {
                    "parsed": {
                        "info": {"owner": "Holder111111111111111111111111111111111111"}
                    }
                }
            },
            {
                "data": {
                    "parsed": {
                        "info": {"owner": "Holder222222222222222222222222222222222222"}
                    }
                }
            },
            {
                "data": {
                    "parsed": {
                        "info": {"owner": "Holder111111111111111111111111111111111111"}
                    }
                }
            },
        ]
    },
}

WALLET_TX_BUY = {
    "blockTime": 1796690000,
    "meta": {
        "err": None,
        "fee": 5000,
        "preBalances": [10_000_000_000, 0],
        "postBalances": [8_999_995_000, 0],
        "preTokenBalances": [],
        "postTokenBalances": [
            {"mint": MINT, "owner": WHALE, "uiTokenAmount": {"uiAmount": 4000.0}}
        ],
    },
    "transaction": {
        "signatures": ["buySig"],
        "message": {"accountKeys": [{"pubkey": WHALE}, {"pubkey": POOL}]},
    },
}
WALLET_TX_SELL = {
    "blockTime": 1796690100,
    "meta": {
        "err": None,
        "fee": 5000,
        "preBalances": [9_000_000_000],
        "postBalances": [9_499_995_000],
        "preTokenBalances": [
            {"mint": MINT, "owner": WHALE, "uiTokenAmount": {"uiAmount": 4000.0}}
        ],
        "postTokenBalances": [
            {"mint": MINT, "owner": WHALE, "uiTokenAmount": {"uiAmount": 0.0}}
        ],
    },
    "transaction": {
        "signatures": ["sellSig"],
        "message": {"accountKeys": [{"pubkey": WHALE}]},
    },
}

RSS = """<?xml version="1.0"?><rss><channel>
<item><title>Solana memecoin $POPCAT surges after listing</title><link>https://news.example/a</link>
<pubDate>{date}</pubDate><description>&lt;p&gt;Big rally for POPCAT {mint}&lt;/p&gt;</description></item>
<item><title>Exchange hack drains funds</title><link>https://news.example/b</link><pubDate>{date}</pubDate></item>
</channel></rss>"""

REDDIT = {
    "data": {
        "children": [
            {
                "data": {
                    "title": "$POPCAT whales accumulating?",
                    "permalink": "/r/solana/comments/x/",
                    "created_utc": time.time() - 600,
                    "selftext": "",
                    "score": 40,
                    "num_comments": 12,
                }
            }
        ]
    }
}

TELEGRAM_HTML = """<div class="tgme_widget_message" data-post="solana/123"><div class="tgme_widget_message_text js-message_text" dir="auto">
New launch on <b>pump.fun</b> $POPCAT trending</div><a class="tgme_widget_message_date"><time datetime="2026-12-08T00:10:00+00:00" class="time">00:10</time></a></div>"""
