"""The Pocket Option assets this bot can analyse, mapped to public data feeds.

Only real-market assets are listed. Pocket Option's OTC assets are priced by the broker
itself (they trade on weekends while the real market is closed), so no outside feed can
see them and the bot never pretends to analyse them.
"""

from __future__ import annotations

from dataclasses import dataclass, field


@dataclass(frozen=True)
class Asset:
    id: str  # stable key, e.g. "EURUSD"
    name: str  # as Pocket Option shows it, e.g. "EUR/USD"
    name_ar: str
    category: str  # forex | crypto | commodity | index | stock
    provider: str  # yahoo | binance
    symbol: str  # provider symbol
    currencies: tuple[str, ...]  # currencies whose high-impact news moves this asset
    watch: bool = False  # in the default "watchlist" scan
    okx: str = ""  # OKX instrument used as a fallback for crypto
    tags: tuple[str, ...] = field(default_factory=tuple)

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "name": self.name,
            "name_ar": self.name_ar,
            "category": self.category,
            "provider": self.provider,
            "symbol": self.symbol,
            "currencies": list(self.currencies),
            "watch": self.watch,
        }


CATEGORY_AR = {
    "forex": "عملات",
    "crypto": "كريبتو",
    "commodity": "سلع",
    "index": "مؤشرات",
    "stock": "أسهم",
}

_CCY_AR = {
    "EUR": "يورو",
    "USD": "دولار",
    "GBP": "باوند",
    "JPY": "ين",
    "AUD": "أسترالي",
    "CAD": "كندي",
    "CHF": "فرنك",
    "NZD": "نيوزيلندي",
}

_FX = [
    ("EURUSD", True),
    ("GBPUSD", True),
    ("USDJPY", True),
    ("AUDUSD", True),
    ("USDCAD", True),
    ("USDCHF", True),
    ("NZDUSD", True),
    ("EURGBP", True),
    ("EURJPY", True),
    ("GBPJPY", True),
    ("AUDJPY", False),
    ("EURAUD", False),
    ("EURCAD", False),
    ("EURCHF", False),
    ("GBPAUD", False),
    ("GBPCAD", False),
    ("GBPCHF", False),
    ("AUDCAD", False),
    ("AUDCHF", False),
    ("AUDNZD", False),
    ("CADJPY", False),
    ("CADCHF", False),
    ("CHFJPY", False),
    ("NZDJPY", False),
]

_CRYPTO = [
    ("BTC", "بيتكوين", True),
    ("ETH", "إيثريوم", True),
    ("SOL", "سولانا", True),
    ("XRP", "ريبل", True),
    ("LTC", "لايتكوين", True),
    ("BNB", "بينانس كوين", False),
    ("DOGE", "دوجكوين", False),
    ("ADA", "كاردانو", False),
    ("DOT", "بولكادوت", False),
    ("LINK", "تشينلينك", False),
    ("AVAX", "أفالانش", False),
    ("TRX", "ترون", False),
    ("TON", "تون", False),
]

_COMMODITIES = [
    ("XAUUSD", "Gold", "الذهب", "GC=F", True),
    ("XAGUSD", "Silver", "الفضة", "SI=F", True),
    ("UKBRENT", "Brent Oil", "نفط برنت", "BZ=F", True),
    ("USCRUDE", "WTI Crude Oil", "النفط الأمريكي", "CL=F", False),
    ("XNGUSD", "Natural Gas", "الغاز الطبيعي", "NG=F", False),
    ("XPTUSD", "Platinum", "البلاتين", "PL=F", False),
    ("XPDUSD", "Palladium", "البلاديوم", "PA=F", False),
]

_INDICES = [
    ("SP500", "S&P 500", "إس آند بي 500", "^GSPC", ("USD",), True),
    ("NASUSD", "NASDAQ 100", "ناسداك 100", "^NDX", ("USD",), True),
    ("DJI30", "Dow Jones", "داو جونز", "^DJI", ("USD",), False),
    ("D30EUR", "DAX 40", "داكس الألماني", "^GDAXI", ("EUR",), False),
    ("100GBP", "FTSE 100", "فوتسي 100", "^FTSE", ("GBP",), False),
    ("F40EUR", "CAC 40", "كاك 40", "^FCHI", ("EUR",), False),
    ("E50EUR", "Euro Stoxx 50", "يورو ستوكس 50", "^STOXX50E", ("EUR",), False),
    ("E35EUR", "IBEX 35", "إيبكس 35", "^IBEX", ("EUR",), False),
    ("JPN225", "Nikkei 225", "نيكاي 225", "^N225", ("JPY",), False),
    ("AUS200", "ASX 200", "أستراليا 200", "^AXJO", ("AUD",), False),
    ("HSI", "Hang Seng", "هانغ سنغ", "^HSI", ("CNY",), False),
]

_STOCKS = [
    ("AAPL", "Apple", "أبل", True),
    ("MSFT", "Microsoft", "مايكروسوفت", False),
    ("TSLA", "Tesla", "تسلا", True),
    ("AMZN", "Amazon", "أمازون", False),
    ("META", "Meta (Facebook)", "ميتا", False),
    ("NFLX", "Netflix", "نتفليكس", False),
    ("GOOGL", "Alphabet (Google)", "جوجل", False),
    ("NVDA", "NVIDIA", "إنفيديا", True),
    ("AMD", "AMD", "إيه إم دي", False),
    ("INTC", "Intel", "إنتل", False),
    ("BA", "Boeing", "بوينغ", False),
    ("KO", "Coca-Cola", "كوكاكولا", False),
    ("MCD", "McDonald's", "ماكدونالدز", False),
    ("PFE", "Pfizer", "فايزر", False),
    ("V", "Visa", "فيزا", False),
    ("JPM", "JPMorgan", "جي بي مورغان", False),
    ("XOM", "ExxonMobil", "إكسون موبيل", False),
    ("C", "Citigroup", "سيتي غروب", False),
]


def _build() -> dict[str, Asset]:
    out: dict[str, Asset] = {}
    for pair, watch in _FX:
        a, b = pair[:3], pair[3:]
        out[pair] = Asset(
            id=pair,
            name=f"{a}/{b}",
            name_ar=f"{_CCY_AR[a]}/{_CCY_AR[b]}",
            category="forex",
            provider="yahoo",
            symbol=f"{pair}=X",
            currencies=(a, b),
            watch=watch,
        )
    for sym, ar, watch in _CRYPTO:
        out[f"{sym}USD"] = Asset(
            id=f"{sym}USD",
            name=f"{sym}/USD",
            name_ar=ar,
            category="crypto",
            provider="binance",
            symbol=f"{sym}USDT",
            okx=f"{sym}-USDT",
            currencies=("USD",),
            watch=watch,
        )
    for aid, name, ar, sym, watch in _COMMODITIES:
        out[aid] = Asset(aid, name, ar, "commodity", "yahoo", sym, ("USD",), watch)
    for aid, name, ar, sym, ccys, watch in _INDICES:
        out[aid] = Asset(aid, name, ar, "index", "yahoo", sym, ccys, watch)
    for sym, name, ar, watch in _STOCKS:
        out[sym] = Asset(sym, name, ar, "stock", "yahoo", sym, ("USD",), watch)
    return out


ASSETS: dict[str, Asset] = _build()


def get_asset(asset_id: str) -> Asset | None:
    return ASSETS.get(asset_id.upper().replace("/", "").replace("_", ""))


def universe(category: str) -> list[Asset]:
    """Assets for a scan: 'watchlist', 'all', or one category."""
    category = (category or "watchlist").lower()
    if category == "all":
        return list(ASSETS.values())
    if category == "watchlist":
        return [a for a in ASSETS.values() if a.watch]
    return [a for a in ASSETS.values() if a.category == category]
