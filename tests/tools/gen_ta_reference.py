"""Generate tests/fixtures/ta_reference.json from the independent `ta` library.

The JS indicators are checked against these values (tails only, where different
warm-up conventions have converged). Dev-only: pip install ta pandas numpy.
"""

import json
import pathlib

import numpy as np
import pandas as pd
import ta

rng = np.random.default_rng(20261220)
N = 400
closes, opens, highs, lows, vols = [], [], [], [], []
price = 100.0
for i in range(N):
    o = price
    c = o * float(np.exp(rng.normal(0, 0.01)))
    h = max(o, c) * (1 + abs(rng.normal(0, 0.004)))
    lo = min(o, c) * (1 - abs(rng.normal(0, 0.004)))
    v = float(rng.lognormal(10, 0.5))
    opens.append(o)
    closes.append(c)
    highs.append(h)
    lows.append(lo)
    vols.append(v)
    price = c

df = pd.DataFrame({"o": opens, "h": highs, "l": lows, "c": closes, "v": vols})


def arr(s):
    return [None if pd.isna(x) else float(f"{x:.12g}") for x in s]


ref = {
    "rsi14": arr(ta.momentum.RSIIndicator(df.c, 14).rsi()),
    "macd": arr(ta.trend.MACD(df.c, 26, 12, 9).macd()),
    "macdSignal": arr(ta.trend.MACD(df.c, 26, 12, 9).macd_signal()),
    "macdHist": arr(ta.trend.MACD(df.c, 26, 12, 9).macd_diff()),
    "atr14": arr(
        ta.volatility.AverageTrueRange(df.h, df.l, df.c, 14).average_true_range()
    ),
    "adx14": arr(ta.trend.ADXIndicator(df.h, df.l, df.c, 14).adx()),
    "plusDI14": arr(ta.trend.ADXIndicator(df.h, df.l, df.c, 14).adx_pos()),
    "minusDI14": arr(ta.trend.ADXIndicator(df.h, df.l, df.c, 14).adx_neg()),
    "bbMid": arr(ta.volatility.BollingerBands(df.c, 20, 2).bollinger_mavg()),
    "bbUpper": arr(ta.volatility.BollingerBands(df.c, 20, 2).bollinger_hband()),
    "bbLower": arr(ta.volatility.BollingerBands(df.c, 20, 2).bollinger_lband()),
    "stochRsiK": arr(ta.momentum.StochRSIIndicator(df.c, 14, 3, 3).stochrsi_k()),
    "stochRsiD": arr(ta.momentum.StochRSIIndicator(df.c, 14, 3, 3).stochrsi_d()),
    "ema21": arr(df.c.ewm(span=21, adjust=False).mean()),
    "sma20": arr(df.c.rolling(20).mean()),
    "donchianUpper20": arr(df.h.rolling(20).max()),
    "donchianLower20": arr(df.l.rolling(20).min()),
}
candles = [
    {
        "t": 1_700_000_000_000 + i * 900_000,
        "o": arr([opens[i]])[0],
        "h": arr([highs[i]])[0],
        "l": arr([lows[i]])[0],
        "c": arr([closes[i]])[0],
        "v": arr([vols[i]])[0],
    }
    for i in range(N)
]
out = pathlib.Path(__file__).resolve().parents[1] / "fixtures" / "ta_reference.json"
out.write_text(
    json.dumps(
        {
            "source": "python ta " + ta.__version__
            if hasattr(ta, "__version__")
            else "python ta",
            "candles": candles,
            "ref": ref,
        }
    )
)
print("wrote", out, "bars", N)
