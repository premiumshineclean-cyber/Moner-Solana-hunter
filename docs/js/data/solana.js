// Solana meme-coin data: DexScreener (discovery, pairs), GeckoTerminal
// (trending pools, unique buyers, OHLCV), RugCheck (token report), Jupiter
// (token stats), trench.bot (bundles, optional) and the mint accounts on the
// chain itself. All public and read-only. Answers carry the time they were read
// (`fetchedAt`), and most can fall back to a recent earlier one.
import { fetchJSON, cached, stamped } from './http.js';
import { rpcClient } from './chain.js';

const DS = 'https://api.dexscreener.com';
const GT = 'https://api.geckoterminal.com/api/v2';
const RC = 'https://api.rugcheck.xyz/v1';
export const SOL_MINT = 'So11111111111111111111111111111111111111112';
const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const isMint = (s) => typeof s === 'string' && MINT_RE.test(s.trim());

const ds = (path, limiter = 'dexscreener', request = {}) => fetchJSON(`${DS}${path}`, { source: 'dexscreener', limiter, ...request });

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
  const results = await Promise.allSettled(feeds.map(([tag, f]) => cached(`feed:${tag}`, 60_000, f, { keepMs: 10 * 60_000 })));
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

// The busiest Solana pair per mint (≤30 mints per call). A chunk that fails
// leaves its coins out; the call fails only when nothing could be read. With
// `keepMs` those coins keep their last pair while it is younger than that:
// for ranking, never for filling a trade. An answer up to `maxAgeMs` old is
// used again.
const lastPairs = new Map();
const KEEP_PAIRS = 1500;
export async function pairsFor(mints, { keepMs = 0, maxAgeMs = 30_000, request = {} } = {}) {
  const out = new Map();
  let error = null;
  for (let i = 0; i < mints.length; i += 30) {
    const chunk = mints.slice(i, i + 30);
    let pairs;
    try {
      pairs = await cached(`pairs:${chunk.join(',')}`, maxAgeMs, async () => stamped(await ds(`/tokens/v1/solana/${chunk.join(',')}`, 'dexscreenerPairs', request)));
    } catch (e) {
      error = e;
      for (const m of keepMs > 0 ? chunk : []) {
        const old = lastPairs.get(m);
        if (old && Date.now() - old.fetchedAt <= keepMs) out.set(m, old);
      }
      continue;
    }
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
  if (error && !out.size) throw error;
  for (const [m, p] of out) { lastPairs.delete(m); lastPairs.set(m, p); }
  while (lastPairs.size > KEEP_PAIRS) lastPairs.delete(lastPairs.keys().next().value);
  return out;
}

// For a trade being opened or followed: asked now, with one short try, because
// a late price is worth less than the next one.
export const livePairs = (mints) => pairsFor(mints, { maxAgeMs: 0, request: { retries: 0, timeoutMs: 6000 } });

export const searchPairs = (q) => ds(`/latest/dex/search?q=${encodeURIComponent(q)}`, 'dexscreenerPairs').then((r) => (r?.pairs || []).filter((p) => p.chainId === 'solana'));
export const trendingMetas = () => cached('metas', 120_000, () => ds('/metas/trending/v1'));

async function geckoPools(kind) {
  const r = await fetchJSON(`${GT}/networks/solana/${kind}?page=1`, { source: 'geckoterminal', headers: { Accept: 'application/json' } });
  return (r?.data || []).map((p) => {
    const id = p.relationships?.base_token?.data?.id || '';
    return { mint: id.startsWith('solana_') ? id.slice(7) : null, pool: p.attributes?.address };
  });
}

// What GeckoTerminal counts for up to 30 pools in one call: how many different
// wallets bought and sold (not just how many trades), the pool's reserve and the
// share of its liquidity that is locked. Map: pool address → attributes.
export async function poolStats(pools) {
  const want = [...new Set((pools || []).filter(isMint))].slice(0, 30);
  if (!want.length) return new Map();
  const r = await cached(`gtpools:${want.join(',')}`, 60_000, async () => {
    const j = await fetchJSON(`${GT}/networks/solana/pools/multi/${want.join(',')}`, { source: 'geckoterminal', headers: { Accept: 'application/json' }, retries: 1 });
    return stamped((j?.data || []).map((p) => p?.attributes).filter((a) => a?.address));
  });
  return new Map(r.map((a) => [a.address, a]));
}

// Candles oldest first: { t (ms), o, h, l, c, v (USD) }.
export async function ohlcv(pool, { timeframe = 'minute', aggregate = 5, limit = 300 } = {}) {
  return cached(`ohlcv:${pool}:${timeframe}:${aggregate}`, 60_000, async () => {
    const r = await fetchJSON(`${GT}/networks/solana/pools/${pool}/ohlcv/${timeframe}?aggregate=${aggregate}&limit=${limit}&currency=usd`, {
      source: 'geckoterminal', headers: { Accept: 'application/json' },
    });
    const list = r?.data?.attributes?.ohlcv_list || [];
    return list.map(([t, o, h, l, c, v]) => ({ t: t * 1000, o, h, l, c, v })).sort((a, b) => a.t - b.t);
  }, { keepMs: 20 * 60_000 });
}

export const rugReport = (mint) => cached(`rug:${mint}`, 15 * 60_000, async () => stamped(await fetchJSON(`${RC}/tokens/${mint}/report`, { source: 'rugcheck', timeoutMs: 15000, retries: 1 })), { keepMs: 6 * 3600_000 });

// Jupiter token stats (organic score, holders, audit, organic volume), up to
// 100 coins a call. Without a key the lite host is asked first and the main one
// when it refuses: Jupiter is retiring the lite host, so either may answer.
const JUP_LITE = 'https://lite-api.jup.ag';
const JUP_MAIN = 'https://api.jup.ag';
let jupFirst = JUP_LITE;
async function jupGet(path, apiKey) {
  if (apiKey) return fetchJSON(`${JUP_MAIN}${path}`, { source: 'jupiter', headers: { 'x-api-key': apiKey } });
  const hosts = jupFirst === JUP_LITE ? [JUP_LITE, JUP_MAIN] : [JUP_MAIN, JUP_LITE];
  let last = null;
  for (const host of hosts) {
    try {
      const r = await fetchJSON(`${host}${path}`, { source: 'jupiter', retries: 1 });
      jupFirst = host;
      return r;
    } catch (e) {
      last = e;
      if (e.paused) break;
    }
  }
  throw last;
}
export async function jupTokens(mints, apiKey) {
  const out = new Map();
  let error = null;
  for (let i = 0; i < mints.length; i += 100) {
    const chunk = mints.slice(i, i + 100);
    try {
      const r = await cached(`jup:${chunk.join(',')}`, 60_000, async () => stamped(await jupGet(`/tokens/v2/search?query=${chunk.join(',')}`, apiKey)), { keepMs: 30 * 60_000 });
      for (const t of Array.isArray(r) ? r : []) if (t?.id) out.set(t.id, t);
    } catch (e) { error = e; }
  }
  if (error && !out.size) throw error;
  return out;
}

// The mint accounts themselves, up to 100 in one RPC call: who may still print
// or freeze, read from the chain rather than from a scanner. A coin the node
// does not return stays out of the map (unknown).
export async function mintAccounts(mints, rpcUrl = '') {
  const want = [...new Set((mints || []).filter(isMint))].slice(0, 100);
  if (!want.length) return new Map();
  const list = await cached(`mints:${want.join(',')}`, 30 * 60_000, async () => {
    const r = await rpcClient(rpcUrl)('getMultipleAccounts', [want, { encoding: 'jsonParsed', commitment: 'confirmed' }]);
    return stamped((r?.value || []).map((a, i) => parseMint(want[i], a)).filter(Boolean));
  });
  return new Map(list.map((x) => [x.mint, x]));
}

export function parseMint(mint, account) {
  const p = account?.data?.parsed;
  if (p?.type !== 'mint' || !p.info || !('mintAuthority' in p.info) || !('freezeAuthority' in p.info)) return null;
  return { mint, program: typeof account.owner === 'string' ? account.owner : '', mintRevoked: p.info.mintAuthority === null, freezeRevoked: p.info.freezeAuthority === null };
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
    return stamped(await fetchJSON(`https://trench.bot/api/bundle/bundle_advanced/${mint}`, { source: 'trench', retries: 0, timeoutMs: 12000 }));
  } catch (e) {
    if (!(e.status >= 400 && e.status < 500) || e.status === 403 || e.status === 429) trenchPausedUntil = Date.now() + TRENCH_PAUSE_MS;
    throw e;
  }
});

export const fearGreed = () => cached('fng', 30 * 60_000, async () => {
  const r = await fetchJSON('https://api.alternative.me/fng/?limit=1', { source: 'alternative.me' });
  const d = r?.data?.[0];
  return d ? stamped({ value: Number(d.value), label: d.value_classification, time: Number(d.timestamp) * 1000 }) : null;
}, { keepMs: 12 * 3600_000 });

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

export const globalMarket = () => cached('global', 30 * 60_000, async () => stamped(parseGlobal(
  await fetchJSON('https://api.coingecko.com/api/v3/global', { source: 'coingecko', limiter: 'coingecko' }),
)), { keepMs: 6 * 3600_000 });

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
