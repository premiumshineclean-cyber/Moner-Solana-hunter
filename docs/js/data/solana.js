// Solana meme-coin data: DexScreener (discovery, pairs), GeckoTerminal
// (trending pools, OHLCV), RugCheck (token report), Jupiter (token stats),
// trench.bot (bundles, optional). All public and read-only.
import { fetchJSON, cached } from './http.js';
import { rpcClient } from './chain.js';

const DS = 'https://api.dexscreener.com';
const GT = 'https://api.geckoterminal.com/api/v2';
const RC = 'https://api.rugcheck.xyz/v1';
export const SOL_MINT = 'So11111111111111111111111111111111111111112';
const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const isMint = (s) => typeof s === 'string' && MINT_RE.test(s.trim());

const ds = (path, limiter = 'dexscreener') => fetchJSON(`${DS}${path}`, { source: 'dexscreener', limiter });

// Discovery feeds. Each returns [{ mint, tag, boost? }] for Solana only, deduplicated.
export async function discoveryFeeds() {
  const feeds = [
    ['boost', () => ds('/token-boosts/latest/v1')],
    ['top-boost', () => ds('/token-boosts/top/v1')],
    ['profile', () => ds('/token-profiles/latest/v1')],
    ['cto', () => ds('/community-takeovers/latest/v1')],
    ['trending', () => geckoPools('trending_pools')],
    ['new', () => geckoPools('new_pools')],
  ];
  const results = await Promise.allSettled(feeds.map(([tag, f]) => cached(`feed:${tag}`, 60_000, f)));
  const byMint = new Map();
  results.forEach((r, k) => {
    if (r.status !== 'fulfilled') return;
    const tag = feeds[k][0];
    const list = Array.isArray(r.value) ? r.value : [];
    for (const it of list) {
      const mint = it.mint || (it.chainId === 'solana' ? it.tokenAddress : null);
      if (!isMint(mint)) continue;
      const e = byMint.get(mint) || { mint, tags: new Set(), boost: 0 };
      e.tags.add(tag);
      if (Number.isFinite(it.totalAmount)) e.boost = Math.max(e.boost, it.totalAmount);
      byMint.set(mint, e);
    }
  });
  return { tokens: [...byMint.values()].map((e) => ({ ...e, tags: [...e.tags] })), failed: results.filter((r) => r.status === 'rejected').length };
}

// The most liquid Solana pair per mint (≤30 mints per call).
export async function pairsFor(mints) {
  const out = new Map();
  for (let i = 0; i < mints.length; i += 30) {
    const chunk = mints.slice(i, i + 30);
    const pairs = await cached(`pairs:${chunk.join(',')}`, 30_000, () => ds(`/tokens/v1/solana/${chunk.join(',')}`, 'dexscreenerPairs'));
    for (const p of Array.isArray(pairs) ? pairs : []) {
      if (p?.chainId !== 'solana') continue;
      const mint = p.baseToken?.address;
      if (!chunk.includes(mint)) continue;
      const prev = out.get(mint);
      // where the trading happens: most 24h volume, then most liquidity
      const liq = (x) => x?.liquidity?.usd ?? -1;
      const vol = (x) => x?.volume?.h24 ?? 0;
      if (!prev || vol(p) > vol(prev) || (vol(p) === vol(prev) && liq(p) > liq(prev))) out.set(mint, p);
    }
  }
  return out;
}

export const searchPairs = (q) => ds(`/latest/dex/search?q=${encodeURIComponent(q)}`, 'dexscreenerPairs').then((r) => (r?.pairs || []).filter((p) => p.chainId === 'solana'));
export const trendingMetas = () => cached('metas', 120_000, () => ds('/metas/trending/v1'));

async function geckoPools(kind) {
  const r = await fetchJSON(`${GT}/networks/solana/${kind}?page=1`, { source: 'geckoterminal', headers: { Accept: 'application/json' } });
  return (r?.data || []).map((p) => {
    const id = p.relationships?.base_token?.data?.id || '';
    return { mint: id.startsWith('solana_') ? id.slice(7) : null, pool: p.attributes?.address };
  });
}

// Candles oldest first: { t (ms), o, h, l, c, v (USD) }.
export async function ohlcv(pool, { timeframe = 'minute', aggregate = 5, limit = 300 } = {}) {
  return cached(`ohlcv:${pool}:${timeframe}:${aggregate}`, 60_000, async () => {
    const r = await fetchJSON(`${GT}/networks/solana/pools/${pool}/ohlcv/${timeframe}?aggregate=${aggregate}&limit=${limit}&currency=usd`, {
      source: 'geckoterminal', headers: { Accept: 'application/json' },
    });
    const list = r?.data?.attributes?.ohlcv_list || [];
    return list.map(([t, o, h, l, c, v]) => ({ t: t * 1000, o, h, l, c, v })).sort((a, b) => a.t - b.t);
  });
}

export const rugReport = (mint) => cached(`rug:${mint}`, 15 * 60_000, () => fetchJSON(`${RC}/tokens/${mint}/report`, { source: 'rugcheck', timeoutMs: 20000 }));

// Jupiter token stats (organic score, holders, audit). Keyless lite host unless a key is set.
export async function jupTokens(mints, apiKey) {
  if (!mints.length) return new Map();
  const base = apiKey ? 'https://api.jup.ag' : 'https://lite-api.jup.ag';
  const headers = apiKey ? { 'x-api-key': apiKey } : {};
  const r = await cached(`jup:${mints.join(',')}`, 60_000, () => fetchJSON(`${base}/tokens/v2/search?query=${mints.join(',')}`, { source: 'jupiter', headers }));
  return new Map((Array.isArray(r) ? r : []).map((t) => [t.id, t]));
}

// Optional: bundle and creator history for pump.fun launches.
// trench.bot is optional, and at times it does not answer at all (from some
// servers every request runs into the timeout). After a failure it is left
// alone for a while instead of holding every screen for its timeout; a coin it
// does not know (404) is no failure.
const TRENCH_PAUSE_MS = 15 * 60_000;
let trenchPausedUntil = 0;
export const resumeTrench = () => { trenchPausedUntil = 0; };
export const trench = (mint) => cached(`trench:${mint}`, 10 * 60_000, async () => {
  if (Date.now() < trenchPausedUntil) throw new Error('trench.bot متوقف مؤقتاً بعد ما فشل');
  try {
    return await fetchJSON(`https://trench.bot/api/bundle/bundle_advanced/${mint}`, { source: 'trench', retries: 0, timeoutMs: 12000 });
  } catch (e) {
    if (!(e.status >= 400 && e.status < 500) || e.status === 403 || e.status === 429) trenchPausedUntil = Date.now() + TRENCH_PAUSE_MS;
    throw e;
  }
});

export const fearGreed = () => cached('fng', 30 * 60_000, async () => {
  const r = await fetchJSON('https://api.alternative.me/fng/?limit=1', { source: 'alternative.me' });
  const d = r?.data?.[0];
  return d ? { value: Number(d.value), label: d.value_classification, time: Number(d.timestamp) * 1000 } : null;
});

// The whole crypto market from CoinGecko: total value, its 24-hour change and
// Bitcoin's share. Context for the briefing only, never a signal gate. A
// missing number stays NaN (unknown), never zero.
export function parseGlobal(json) {
  const d = json?.data;
  const mcap = Number(d?.total_market_cap?.usd);
  if (!(mcap > 0)) return null;
  const num = (x) => (x === null || x === undefined || x === '' ? NaN : Number(x));
  return { mcapUsd: mcap, chg24: num(d.market_cap_change_percentage_24h_usd), btcDom: num(d.market_cap_percentage?.btc) };
}

export const globalMarket = () => cached('global', 30 * 60_000, async () => parseGlobal(
  await fetchJSON('https://api.coingecko.com/api/v3/global', { source: 'coingecko', limiter: 'coingecko' }),
));

// Wallet holdings through a Solana RPC (the user's link, else the public ones).
export async function walletTokens(owner, rpcUrl = '') {
  const rpc = rpcClient(rpcUrl);
  const [bal, spl, t22] = await Promise.all([
    rpc('getBalance', [owner]),
    rpc('getTokenAccountsByOwner', [owner, { programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' }, { encoding: 'jsonParsed' }]),
    rpc('getTokenAccountsByOwner', [owner, { programId: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb' }, { encoding: 'jsonParsed' }]),
  ]);
  const tokens = [...(spl?.value || []), ...(t22?.value || [])]
    .map((a) => a.account?.data?.parsed?.info)
    .filter((i) => i && Number(i.tokenAmount?.uiAmount) > 0)
    .map((i) => ({ mint: i.mint, amount: Number(i.tokenAmount.uiAmount) }));
  return { sol: (bal?.value ?? 0) / 1e9, tokens };
}
