// Deterministic synthetic candles for tests.
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gauss(rand) {
  const u = Math.max(rand(), 1e-12);
  const v = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

// Random walk with regime switches (trend up, trend down, range) so every strategy fires.
export function syntheticCandles(n, { seed = 7, start = Date.UTC(2026, 9, 1), stepMs = 900_000, price = 100 } = {}) {
  const rand = mulberry32(seed);
  const out = [];
  let p = price;
  let drift = 0;
  for (let i = 0; i < n; i++) {
    if (i % 150 === 0) drift = [0.0012, -0.0012, 0, 0.0006, -0.0006][Math.floor(rand() * 5)];
    const o = p;
    const c = o * Math.exp(drift + gauss(rand) * 0.006);
    const h = Math.max(o, c) * (1 + Math.abs(gauss(rand)) * 0.002);
    const l = Math.min(o, c) * (1 - Math.abs(gauss(rand)) * 0.002);
    const v = 1000 * Math.exp(gauss(rand) * 0.6) * (1 + Math.abs(c - o) / o * 200);
    out.push({ t: start + i * stepMs, o, h, l, c, v });
    p = c;
  }
  return out;
}

// DexScreener with one price per coin; every other address goes to `rest`.
export const withPrices = (prices, rest) => async (url, options) => {
  const [, mints] = String(url).split('/tokens/v1/solana/');
  if (!mints) return rest(url, options);
  const rows = mints.split(',').filter((x) => prices[x] > 0)
    .map((x) => ({ chainId: 'solana', baseToken: { address: x }, priceUsd: String(prices[x]), volume: { h24: 1 }, liquidity: { usd: 1 } }));
  return new Response(JSON.stringify(rows), { status: 200 });
};
