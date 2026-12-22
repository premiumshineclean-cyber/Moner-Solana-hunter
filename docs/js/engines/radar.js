// Launch radar maths. A pump.fun launch is judged from what is known at
// creation (dev buy, creator history, name) and what arrives after it: the
// token's metadata, DexScreener market data and the on-chain check of who
// bought in the first blocks. Pure: no network and no clock; time comes in.
import { fieldName } from './memeSafety.js';

// pump.fun bonding curve, approximate: tokens leave the curve until about
// 793M of the 1B supply are sold, then the token graduates (about 410 SOL of
// market cap, near $70K).
export const PUMP = {
  supply: 1e9,
  initVSol: 30,
  initVTokens: 1_073_000_000,
  curveTokens: 793_100_000,
};
const K = PUMP.initVSol * PUMP.initVTokens;
PUMP.startMcapSol = (K * PUMP.supply) / PUMP.initVTokens ** 2;
PUMP.gradMcapSol = (K * PUMP.supply) / (PUMP.initVTokens - PUMP.curveTokens) ** 2;

// USD per token at graduation, where the PumpSwap pool opens, from the SOL price.
export const gradPriceUsd = (solUsd) => (solUsd > 0 ? (PUMP.gradMcapSol / PUMP.supply) * solUsd : NaN);
// Within this multiple of its graduation price a graduated coin is near the
// level a retest is bought at; above it, buying is chasing.
export const GRAD_ZONE = 1.5;

export const SNIPE_SLOTS = 3; // blocks after creation that count as sniping
export const HISTORY_MS = 24 * 3600_000;
export const STAGE_AR = { fresh: 'لسا منطلقة', early: 'بداية المنحنى', running: 'ماشية', graduating: 'قرب التخرج', migrated: 'تخرجت', stalled: 'واقفة' };
export const VERDICT_AR = { promising: 'واعدة', watch: 'راقبها', weak: 'ضعيفة', danger: 'خطر' };

// Rules taken from the meme-coin-hunter library: how many videos said it and one source.
export const RULES = {
  half2x: { n: 4, url: 'https://youtu.be/-CqeZXmiF50' },
  initials: { n: 3, url: 'https://youtu.be/Qa4fxJ1m_Vs' },
  beforeMigration: { n: 2, url: 'https://youtu.be/870BhZZXy2w' },
  migrationRetest: { n: 2, url: 'https://youtu.be/UgNhBWkKUEM' },
  devSellOrder: { n: 2, url: 'https://youtu.be/AdjBfh94FU0' },
  snipers: { n: 3, url: 'https://youtu.be/-aidVeOuMGk' },
  bundles: { n: 4, url: 'https://youtu.be/QkSlTHBNz1o' },
  fewGraduate: { n: 2, url: 'https://youtu.be/3YRJ4Jblzvg' },
  followDevs: { n: 1, url: 'https://youtu.be/URsU1PX0eYE' },
  copycat: { n: 2, url: 'https://youtu.be/B7C7yLI6MyE' },
};

// Tickers of coins that already exist. A new launch that takes one of them is
// not that coin: it is a copy that catches people who search by ticker.
export const FAMOUS_TICKERS = new Set([
  'sol', 'wsol', 'btc', 'wbtc', 'eth', 'weth', 'usdc', 'usdt', 'bnb', 'xrp', 'ada', 'doge', 'shib', 'pepe',
  'bonk', 'wif', 'jup', 'ray', 'pyth', 'jto', 'popcat', 'pnut', 'fartcoin', 'trump', 'melania', 'pump', 'hype',
]);

const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,48}$/;
export const isAddress = (s) => typeof s === 'string' && MINT.test(s.trim());

// --- addresses ---------------------------------------------------------------

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function base58Bytes(s) {
  if (typeof s !== 'string' || !s) return null;
  let n = 0n;
  for (const ch of s) {
    const v = B58.indexOf(ch);
    if (v < 0) return null;
    n = n * 58n + BigInt(v);
  }
  const out = [];
  while (n > 0n) { out.push(Number(n & 255n)); n >>= 8n; }
  for (const ch of s) { if (ch !== '1') break; out.push(0); }
  return Uint8Array.from(out.reverse());
}

// Whether a 32-byte address is a point on the ed25519 curve, the way Solana
// decides it. Wallets are keypairs, so they are on the curve; program-derived
// addresses (a pump.fun bonding curve, Mayhem's agent vault, an AMM pool) are
// off it, so they are never counted as buyers or holders. null = not an address.
const FP = 2n ** 255n - 19n;
const ED_D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n;
const powMod = (b, e, m) => {
  let r = 1n;
  let x = b % m;
  for (let k = e; k > 0n; k >>= 1n) {
    if (k & 1n) r = (r * x) % m;
    x = (x * x) % m;
  }
  return r;
};
const curveMemo = new Map();
export function isOnCurve(address) {
  if (curveMemo.has(address)) return curveMemo.get(address);
  const bytes = base58Bytes(address);
  let out = null;
  if (bytes && bytes.length === 32) {
    let y = 0n;
    for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(bytes[i]);
    y = (y & ((1n << 255n) - 1n)) % FP;
    const y2 = (y * y) % FP;
    const w = (((y2 - 1n + FP) % FP) * ((ED_D * y2 + 1n) % FP)) % FP;
    out = w === 0n || powMod(w, (FP - 1n) / 2n, FP) === 1n;
  }
  if (curveMemo.size > 5000) curveMemo.clear();
  curveMemo.set(address, out);
  return out;
}
const programAccount = (owner) => isOnCurve(owner) === false;
const num = (v) => (v === null || v === undefined || v === '' ? NaN : Number(v));
const str = (v, max = 80) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const clamp01 = (x) => Math.min(1, Math.max(0, x));
export const shortAddr = (a) => (typeof a === 'string' && a.length > 10 ? `${a.slice(0, 4)}…${a.slice(-4)}` : a || '');

// --- the PumpPortal stream ------------------------------------------------------

// One message of PumpPortal's data stream. Field names are read loosely: the
// stream is not documented field by field, so anything unexpected is "unknown".
export function parsePumpMessage(raw, now = 0) {
  let m = raw;
  if (typeof raw === 'string') {
    try { m = JSON.parse(raw); } catch { return { kind: 'unknown' }; }
  }
  if (!m || typeof m !== 'object' || Array.isArray(m)) return { kind: 'unknown' };
  const mint = str(m.mint, 64);
  const tx = str(m.txType, 24).toLowerCase();
  if (!mint) return typeof m.message === 'string' || typeof m.errors === 'string' ? { kind: 'ack', text: str(m.message || m.errors, 200) } : { kind: 'unknown' };
  if (!MINT.test(mint)) return { kind: 'unknown' };
  if (tx === 'create' || (!tx && (m.name !== undefined || m.symbol !== undefined) && m.uri !== undefined)) return { kind: 'create', launch: launchFromCreate(m, mint, now) };
  if (tx.includes('migrat') || (!tx && /raydium|pump-?amm|pumpswap/i.test(str(m.pool, 24)))) return { kind: 'migrate', mint, at: now, pool: str(m.pool, 24), signature: str(m.signature, 100) };
  if (tx === 'buy' || tx === 'sell') return { kind: 'trade', mint, side: tx, sol: num(m.solAmount), trader: str(m.traderPublicKey, 64), at: now };
  return { kind: 'unknown' };
}

function launchFromCreate(m, mint, now) {
  return {
    mint,
    name: str(m.name, 60),
    symbol: str(m.symbol, 20),
    uri: str(m.uri, 300),
    creator: isAddress(m.traderPublicKey) ? m.traderPublicKey.trim() : '',
    curve: isAddress(m.bondingCurveKey) ? m.bondingCurveKey.trim() : '',
    signature: str(m.signature, 100),
    pool: str(m.pool, 24).toLowerCase() || 'pump',
    devBuyTokens: num(m.initialBuy),
    devBuySol: num(m.solAmount),
    mcapSol: num(m.marketCapSol),
    vTokens: num(m.vTokensInBondingCurve),
    createdAt: now,
    seen: 'created',
    meta: null,
    metaStatus: 'pending',
    market: null,
    forensics: null,
    migrated: false,
  };
}

// A token that reached the radar some other way (migration, a tracked wallet's
// buy, a news item or a link): only its address is known.
export function stubLaunch(mint, now, seen = 'other') {
  return { mint, name: '', symbol: '', uri: '', creator: '', curve: '', signature: '', pool: 'pump', devBuyTokens: NaN, devBuySol: NaN, mcapSol: NaN, vTokens: NaN, createdAt: now, seen, meta: null, metaStatus: 'none', market: null, forensics: null, migrated: false };
}

// --- metadata (pump.fun keeps it on IPFS) --------------------------------------

// Only https links are followed or shown: no javascript:, data: or bare text.
export function safeUrl(v) {
  if (typeof v !== 'string') return '';
  const s = v.trim();
  return /^https:\/\/[^\s<>"']+$/i.test(s) && s.length <= 400 ? s : '';
}

export function metaUrl(uri) {
  if (typeof uri !== 'string') return '';
  const s = uri.trim();
  if (s.startsWith('ipfs://')) return `https://ipfs.io/ipfs/${s.slice(7)}`;
  return safeUrl(s);
}

function social(v, kind) {
  if (typeof v !== 'string' || !v.trim()) return '';
  const s = v.trim();
  if (kind === 'twitter' && /^@?[A-Za-z0-9_]{1,15}$/.test(s)) return `https://x.com/${s.replace('@', '')}`;
  if (kind === 'telegram' && /^@?[A-Za-z0-9_]{4,32}$/.test(s)) return `https://t.me/${s.replace('@', '')}`;
  if (/^http:\/\//i.test(s)) return safeUrl(`https://${s.slice(7)}`);
  if (!/^https?:\/\//i.test(s) && /^[a-z0-9.-]+\.[a-z]{2,}(\/\S*)?$/i.test(s)) return safeUrl(`https://${s}`);
  return safeUrl(s);
}

export function cleanMeta(m) {
  if (!m || typeof m !== 'object') return { description: '', twitter: '', telegram: '', website: '', image: '' };
  return {
    description: str(m.description, 400),
    twitter: social(m.twitter, 'twitter'),
    telegram: social(m.telegram, 'telegram'),
    website: social(m.website, 'website'),
    image: safeUrl(m.image),
  };
}

// --- DexScreener market --------------------------------------------------------

// The best pair of one token from a /tokens/v1 answer (several pairs can exist
// once it has moved from the curve to an exchange).
export function marketFromPairs(pairs, mint, at) {
  const own = (Array.isArray(pairs) ? pairs : []).filter((p) => p?.baseToken?.address === mint);
  if (!own.length) return null;
  const rank = (p) => (num(p.liquidity?.usd) || 0) + (num(p.volume?.h1) || 0) / 10;
  const p = own.slice().sort((a, b) => rank(b) - rank(a))[0];
  const priceUsd = num(p.priceUsd);
  const priceNative = num(p.priceNative);
  const links = [];
  for (const s of p.info?.socials || []) { const url = safeUrl(s?.url); if (url) links.push({ type: str(s.type, 20) || 'link', url }); }
  for (const w of p.info?.websites || []) { const url = safeUrl(w?.url); if (url) links.push({ type: 'website', url }); }
  return {
    pair: str(p.pairAddress, 64),
    dex: str(p.dexId, 24),
    url: safeUrl(p.url),
    name: str(p.baseToken?.name, 60),
    symbol: str(p.baseToken?.symbol, 20),
    priceUsd,
    solUsd: priceUsd > 0 && priceNative > 0 ? priceUsd / priceNative : NaN,
    mcapUsd: num(p.marketCap ?? p.fdv),
    liqUsd: num(p.liquidity?.usd),
    buysM5: num(p.txns?.m5?.buys) || 0,
    sellsM5: num(p.txns?.m5?.sells) || 0,
    buysH1: num(p.txns?.h1?.buys) || 0,
    sellsH1: num(p.txns?.h1?.sells) || 0,
    volM5: num(p.volume?.m5) || 0,
    volH1: num(p.volume?.h1) || 0,
    chgM5: num(p.priceChange?.m5),
    chgH1: num(p.priceChange?.h1),
    createdAt: num(p.pairCreatedAt),
    profile: Boolean(p.info),
    links,
    at,
  };
}

export function applyMarket(l, market) {
  if (!market) return l;
  l.market = market;
  if (!l.symbol) l.symbol = market.symbol;
  if (!l.name) l.name = market.name;
  // On an exchange rather than the pump.fun curve: it has graduated.
  if (/pumpswap|raydium|meteora|orca/i.test(market.dex) && (l.pool === 'pump' || !l.pool)) l.migrated = true;
  if (l.seen !== 'created' && Number.isFinite(market.createdAt) && market.createdAt < l.createdAt) l.createdAt = market.createdAt;
  return l;
}

// --- curve progress and stage --------------------------------------------------

export const devBuyPct = (l) => (Number.isFinite(l?.devBuyTokens) ? (l.devBuyTokens / PUMP.supply) * 100 : NaN);
const progressFromVTokens = (vT) => clamp01((PUMP.initVTokens - vT) / PUMP.curveTokens);
const progressFromMcapSol = (mc) => (mc > 0 ? progressFromVTokens(Math.sqrt((K * PUMP.supply) / mc)) : NaN);

// Share of the curve sold, 0..1 (1 once graduated). Approximate.
export function bondingProgress(l) {
  if (!l) return NaN;
  if (l.migrated) return 1;
  if (l.pool && l.pool !== 'pump') return NaN;
  const m = l.market;
  if (m && Number.isFinite(m.mcapUsd) && m.solUsd > 0) return progressFromMcapSol(m.mcapUsd / m.solUsd);
  if (Number.isFinite(l.vTokens) && l.vTokens > 0) return progressFromVTokens(l.vTokens);
  if (Number.isFinite(l.mcapSol)) return progressFromMcapSol(l.mcapSol);
  return NaN;
}

export function stageOf(l, now) {
  if (l.migrated) return 'migrated';
  const p = bondingProgress(l);
  const age = now - (l.createdAt || now);
  if (p >= 0.85) return 'graduating';
  if (p >= 0.4) return 'running';
  if (age > 20 * 60_000 && !(p >= 0.08)) return 'stalled';
  if (age < 3 * 60_000 && !(p >= 0.08)) return 'fresh';
  return 'early';
}

// How many times its graduation price a graduated coin trades at; NaN when it
// has not graduated or a price is unknown.
export function gradMultiple(l) {
  if (!l?.migrated) return NaN;
  const g = gradPriceUsd(l.market?.solUsd);
  const p = l.market?.priceUsd;
  return g > 0 && p > 0 ? p / g : NaN;
}

// --- creator and name history --------------------------------------------------

export const normKey = (s) => (typeof s === 'string' ? s.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '') : '');

export function loadHistory(h) {
  const ok = (o) => (o && typeof o === 'object' && !Array.isArray(o) ? o : {});
  const out = { creators: {}, names: {} };
  for (const part of ['creators', 'names']) {
    for (const [k, v] of Object.entries(ok(h?.[part]))) if (Array.isArray(v)) out[part][k] = v.filter(Number.isFinite);
  }
  return out;
}

// Records a launch and returns how many launches the creator made, and how many
// earlier launches used the same name or ticker, in the last 24 hours.
export function noteLaunch(hist, l, now) {
  const cut = now - HISTORY_MS;
  const recent = (arr) => (arr || []).filter((t) => t >= cut);
  let creatorCount = 1;
  if (l.creator) {
    const list = recent(hist.creators[l.creator]);
    list.push(now);
    hist.creators[l.creator] = list;
    creatorCount = list.length;
  }
  let cloneCount = 0;
  for (const key of [`s:${normKey(l.symbol)}`, `n:${normKey(l.name)}`]) {
    if (key.length < 4) continue; // "s:" plus at least two characters
    const list = recent(hist.names[key]);
    cloneCount = Math.max(cloneCount, list.length);
    list.push(now);
    hist.names[key] = list;
  }
  return { creatorCount, cloneCount };
}

export function pruneHistory(hist, now, maxEntries = 6000) {
  const cut = now - HISTORY_MS;
  const out = { creators: {}, names: {} };
  const entries = [];
  for (const part of ['creators', 'names']) {
    for (const [k, v] of Object.entries(hist[part] || {})) {
      const keep = v.filter((t) => t >= cut).sort((a, b) => a - b).slice(-20);
      if (keep.length) entries.push([part, k, keep]);
    }
  }
  // Keys seen more than once go first: the serial-launcher and clone checks need
  // them. Then the most recent. 20 times per key is more than any check counts.
  const last = (e) => e[2][e[2].length - 1];
  entries.sort((a, b) => (b[2].length > 1) - (a[2].length > 1) || last(b) - last(a));
  let total = 0;
  for (const [part, k, keep] of entries) {
    if (total + keep.length > maxEntries) break;
    out[part][k] = keep;
    total += keep.length;
  }
  return out;
}

// The first of the user's keywords found in the token's name, ticker or
// description. Short keywords must match a whole word or the ticker.
export function matchKeyword(l, keywords = []) {
  const text = [l.name, l.symbol, l.meta?.description].filter(Boolean).join(' ').toLowerCase().normalize('NFKC');
  const words = new Set(text.split(/[^\p{L}\p{N}]+/u).filter(Boolean));
  const flat = normKey(text);
  for (const raw of keywords || []) {
    const k = String(raw).toLowerCase().normalize('NFKC').trim();
    if (!k) continue;
    const kw = normKey(k);
    if (!kw) continue;
    if (/\s/.test(k) ? flat.includes(kw) : words.has(k) || normKey(l.symbol) === kw || (kw.length >= 4 && flat.includes(kw))) return raw.trim();
  }
  return null;
}

// --- on-chain check -------------------------------------------------------------

const uiAmount = (u) => {
  if (!u) return 0;
  if (u.uiAmountString !== undefined && Number.isFinite(Number(u.uiAmountString))) return Number(u.uiAmountString);
  if (u.uiAmount !== null && u.uiAmount !== undefined && Number.isFinite(Number(u.uiAmount))) return Number(u.uiAmount);
  return Number(u.amount) / 10 ** (Number(u.decimals) || 0) || 0;
};
export const tokenAmount = uiAmount;

export function feePayer(tx) {
  const k = tx?.transaction?.message?.accountKeys?.[0];
  return typeof k === 'string' ? k : k?.pubkey || '';
}

// Change of each owner's balance of `mint` in one parsed transaction.
// Whether this transaction launched the coin: nobody held it before, and a
// program's account (the bonding curve, a launchpad's vault) took its supply. A
// coin whose maker minted it to a wallet, long before its pool, has no such
// block, and neither does a history that starts in the middle.
export function isLaunch(tx, mint) {
  const of = (list) => (list || []).filter((b) => b?.mint === mint);
  return !of(tx?.meta?.preTokenBalances).length && of(tx?.meta?.postTokenBalances).some((b) => programAccount(b.owner));
}

export function tokenDeltas(tx, mint) {
  const meta = tx?.meta;
  const out = new Map();
  if (!meta) return out;
  const sum = (list) => {
    const m = new Map();
    for (const b of list || []) if (b?.mint === mint && b.owner) m.set(b.owner, (m.get(b.owner) || 0) + uiAmount(b.uiTokenAmount));
    return m;
  };
  const pre = sum(meta.preTokenBalances);
  const post = sum(meta.postTokenBalances);
  for (const o of new Set([...pre.keys(), ...post.keys()])) out.set(o, (post.get(o) || 0) - (pre.get(o) || 0));
  return out;
}

// The token accounts of `mint` each owner has in one parsed transaction.
export function tokenAccounts(tx, mint) {
  const keys = tx?.transaction?.message?.accountKeys || [];
  const out = new Map();
  for (const b of tx?.meta?.postTokenBalances || []) {
    if (b?.mint !== mint || !b.owner || !Number.isInteger(b.accountIndex)) continue;
    const k = keys[b.accountIndex];
    const a = typeof k === 'string' ? k : k?.pubkey;
    if (isAddress(a)) out.set(b.owner, [...(out.get(b.owner) || []), a]);
  }
  return out;
}

// Change of each mint held by `owner` in one parsed transaction.
export function walletDeltas(tx, owner) {
  const meta = tx?.meta;
  const out = new Map();
  if (!meta) return out;
  const add = (list, sign) => {
    for (const b of list || []) if (b?.owner === owner && b.mint) out.set(b.mint, (out.get(b.mint) || 0) + sign * uiAmount(b.uiTokenAmount));
  };
  add(meta.preTokenBalances, -1);
  add(meta.postTokenBalances, 1);
  return out;
}

// Who bought in the creation block (a bundle) and in the next few blocks
// (snipers), what the developer holds now, and how concentrated the holders
// are. `sigs` are the mint's signatures newest first, as the RPC returns them;
// `txs` the parsed transactions that could be read, by signature.
export function forensicsFromChain({ sigs = [], txs = {}, mint, dev = '', curve = '', largest = [], owners = {}, devBalance = NaN, devBuyTokens = NaN, migrated = false, supply = PUMP.supply } = {}) {
  const ok = sigs.filter((s) => s && !s.err && Number.isFinite(s.slot));
  if (!ok.length) return { error: 'no-history' };
  const creationSlot = Math.min(...ok.map((s) => s.slot));
  const oldestFirst = ok.slice().reverse();
  const bundle = oldestFirst.filter((s) => s.slot === creationSlot);
  const snipe = oldestFirst.filter((s) => s.slot > creationSlot && s.slot <= creationSlot + SNIPE_SLOTS);
  const devAddr = dev || feePayer(txs[bundle[0]?.signature]);
  const bundlers = new Map();
  const snipers = new Map();
  let devBought = 0;
  let read = 0;
  let missing = 0;
  let missingBundle = 0;
  const accounts = new Set();
  for (const s of [...bundle, ...snipe]) {
    const tx = txs[s.signature];
    if (!tx) {
      missing += 1;
      if (s.slot === creationSlot) missingBundle += 1;
      continue;
    }
    read += 1;
    const held = s.slot === creationSlot ? tokenAccounts(tx, mint) : null;
    for (const [owner, d] of tokenDeltas(tx, mint)) {
      // The curve receives the minted supply in the creation transaction, and a
      // Mayhem coin's agent receives a second billion: neither is a buyer.
      if (!(d > 0) || owner === curve || programAccount(owner)) continue;
      if (owner === devAddr) { devBought += d; continue; }
      const map = s.slot === creationSlot ? bundlers : snipers;
      map.set(owner, (map.get(owner) || 0) + d);
      for (const a of held?.get(owner) || []) accounts.add(a);
    }
  }
  // A pump.fun coin launched in Mayhem Mode starts with 2e9 tokens, half of them
  // held by an agent for 24 hours: shares are measured against the public 1e9.
  const mayhem = /pump$/.test(mint || '') && supply > PUMP.supply * 1.5;
  const full = mayhem ? PUMP.supply : supply > 0 ? supply : PUMP.supply;
  const pct = (tokens) => (tokens / full) * 100;
  const total = (map) => [...map.values()].reduce((a, b) => a + b, 0);
  const bought = devBought > 0 ? devBought : Number.isFinite(devBuyTokens) ? devBuyTokens : 0;
  // Holder concentration without program accounts: the curve, the pool after
  // graduation, Mayhem's agent. When the largest account's owner is unknown and
  // it holds over 15%, it is taken to be the pool, as before.
  let rest = (largest || []).filter((a) => a && Number.isFinite(a.amount) && a.amount > 0);
  let excludedPool = false;
  const before = rest.length;
  rest = rest.filter((a) => {
    const o = owners[a.address];
    return !(o && (o === curve || programAccount(o)));
  });
  if (rest.length < before) excludedPool = true;
  else if (rest.length && !owners[rest[0].address] && pct(rest[0].amount) > 15 && (migrated || !curve)) {
    rest = rest.slice(1);
    excludedPool = true;
  }
  const top10 = rest.slice(0, 10).reduce((s, a) => s + a.amount, 0);
  const out = {
    creationSlot,
    bundleTx: bundle.length,
    sniperTx: snipe.length,
    bundlers: bundlers.size,
    snipers: snipers.size,
    bundlePct: pct(total(bundlers)),
    sniperPct: pct(total(snipers)),
    dev: devAddr,
    devBoughtPct: bought > 0 ? pct(bought) : NaN,
    devNowPct: Number.isFinite(devBalance) ? pct(devBalance) : NaN,
    devSold: Number.isFinite(devBalance) && bought > 0 ? devBalance < bought * 0.5 : null,
    top10Pct: rest.length ? pct(top10) : NaN,
    excludedPool,
    supply,
    mayhem,
    read,
    missing,
    partial: missing > 0,
    // The creation block and the blocks after it are separate questions: one
    // can be answered in full while the other is not.
    bundlePartial: missingBundle > 0,
    sniperPartial: missing > missingBundle,
    bundleAccounts: [...accounts].slice(0, 100),
  };
  // Buyers can never hold more than the supply. A reading that says otherwise
  // misread the chain, and is not used at all.
  const shares = [out.bundlePct, out.sniperPct, out.devBoughtPct, out.devNowPct, out.top10Pct].filter(Number.isFinite);
  const boughtAll = out.bundlePct + out.sniperPct + (Number.isFinite(out.devBoughtPct) ? out.devBoughtPct : 0);
  if (shares.some((x) => x > 100.5) || boughtAll > 100.5) {
    return { error: 'قراءة السلسلة طلعت غير منطقية (نسبة فوق 100%)، فما اعتمدناها', implausible: true, read, missing };
  }
  return out;
}

// --- score ------------------------------------------------------------------------

// 0-100 with the reasons. Any danger flag makes the verdict "danger" whatever
// the number says.
export function scoreLaunch(l, { now, minScore = 70 } = {}) {
  const flags = [];
  // `about` marks a flag another part of the judgement already weighs: 'price'
  // for what the price is doing now, 'record' for what past launches say.
  const add = (level, text, rule = null, about = null) => flags.push({ level, text, rule, ...(about ? { about } : {}) });
  let s = 50;
  const stage = stageOf(l, now);
  const progress = bondingProgress(l);
  const age = now - (l.createdAt || now);

  const meta = l.meta;
  const links = { twitter: meta?.twitter, telegram: meta?.telegram, website: meta?.website };
  for (const x of l.market?.links || []) {
    if (/twitter|x\.com/i.test(x.type + x.url) && !links.twitter) links.twitter = x.url;
    else if (/telegram/i.test(x.type) && !links.telegram) links.telegram = x.url;
    else if (x.type === 'website' && !links.website) links.website = x.url;
  }
  const nLinks = [links.twitter, links.telegram, links.website].filter(Boolean).length;
  if (l.metaStatus === 'ok' || l.market?.links?.length) {
    if (!nLinks) { s -= 12; add('warn', 'ما في تويتر ولا تيليجرام ولا موقع: ما في مجتمع يبني عليه'); } else {
      s += 4 * nLinks + (links.twitter ? 4 : 0);
      add('good', `عنده ${[links.twitter && 'تويتر', links.telegram && 'تيليجرام', links.website && 'موقع'].filter(Boolean).join(' و')}`);
    }
    if (links.twitter && /\/status\/\d+/.test(links.twitter)) { s -= 6; add('warn', 'رابط تويتر لتغريدة مش لحساب المشروع: غالباً ركوب على تغريدة مشهور'); }
  }

  const dev = devBuyPct(l);
  if (dev > 20) { s -= 30; add('danger', `المطوّر اشترى ${dev.toFixed(1)}% عند الإطلاق: بيقدر يهدّ السعر لحاله`); } else if (dev > 10) { s -= 15; add('warn', `المطوّر اشترى ${dev.toFixed(1)}% عند الإطلاق (الحد المقبول 5% وبعضهم بيقبل 8%)`); } else if (dev >= 0.5 && dev <= 5) { s += 4; add('good', `المطوّر حط حصة معقولة (${dev.toFixed(1)}%)`); }

  if (l.creatorCount >= 3) { s -= 25; add('danger', `نفس المطوّر أطلق ${l.creatorCount} عملات خلال 24 ساعة: مُطلِق متسلسل`); } else if (l.creatorCount === 2) { s -= 10; add('warn', 'نفس المطوّر أطلق عملة ثانية اليوم'); }
  if (l.cloneCount >= 1) { s -= 12; add('warn', `نفس الاسم أو الرمز انطلق ${l.cloneCount === 1 ? 'مرة قبلها' : `${l.cloneCount} مرات قبلها`} اليوم: احتمال نسخة`); }
  if (FAMOUS_TICKERS.has(normKey(l.symbol))) { s -= 15; add('warn', `الرمز «${l.symbol}» هو رمز عملة معروفة: هاي مش الأصلية، والأصلية عنوانها غير. تأكد من العنوان قبل أي شراء`, RULES.copycat); }
  if (l.trackedDev) { s += 10; add('good', 'مطوّر من قائمتك', RULES.followDevs); }
  if (l.keyword) { s += 8; add('good', `يطابق كلمتك «${l.keyword}»`); }
  if (l.smartBuys?.length) { s += 12; add('good', `${l.smartBuys.length === 1 ? 'محفظة' : `${l.smartBuys.length} محافظ`} من قائمتك اشترت`); }
  if (l.news) { s += 5; add('good', l.news === 'boost' ? 'المشروع بيدفع ترويج على DexScreener' : 'المشروع عمل بروفايل على DexScreener مع روابطه'); }
  // Set by the server: a world trend the name rides, and what its own record
  // of past launches says about launches like this one.
  const tb = Math.max(0, Math.min(8, Math.round(Number(l.trend?.boost) || 0)));
  if (l.trend?.term && tb) { s += tb; add('good', `اسمها على ترند عالمي هلق: «${l.trend.term}» (${l.trend.sourceAr || 'الأخبار'})`); }
  const ld = Math.max(-12, Math.min(12, Math.round(Number(l.learned?.delta) || 0)));
  if (ld && typeof l.learned?.text === 'string') { s += ld; add(ld > 0 ? 'good' : 'warn', l.learned.text, null, 'record'); }

  const m = l.market;
  if (m) {
    const tx = m.buysM5 + m.sellsM5;
    if (tx >= 30 && m.buysM5 >= 1.5 * m.sellsM5) { s += 10; add('good', `طلب قوي: ${m.buysM5} شراء مقابل ${m.sellsM5} بيع بآخر 5 دقايق`); } else if (tx >= 20 && m.sellsM5 > 1.5 * m.buysM5) { s -= 10; add('warn', `البيع غالب: ${m.sellsM5} بيع مقابل ${m.buysM5} شراء بآخر 5 دقايق`, null, 'price'); }
    if (m.volM5 >= 5000) s += 5;
    if (m.chgM5 > 100) add('warn', `طلعت ${Math.round(m.chgM5)}% بخمس دقايق: لا تطارد الشمعة الخضراء`, null, 'price');
  }
  if (progress >= 0.15 && progress < 0.85 && age < 30 * 60_000) { s += 6; add('good', `ماشية على منحنى الإطلاق (${Math.round(progress * 100)}% تقريباً)`); }
  if (stage === 'stalled') { s -= 15; add('warn', 'واقفة: مرّ وقت وما في اهتمام'); }
  if (stage === 'graduating') add('info', 'قرب التخرج كتير قنّاصين بيبيعوا: الأفضل تبيع جزء قبله وترجع تشتري هبوط ما بعده', RULES.beforeMigration);
  if (l.migrated) { s += 5; add('good', 'تخرجت للمنصة الكبيرة (تقريباً 1% بس من الإطلاقات بيوصلوا)', RULES.fewGraduate); }
  const above = gradMultiple(l);
  if (above >= GRAD_ZONE) add('warn', `فوق مستوى التخرج بـ ${above.toFixed(1)}x: لا تطارد، الدخول عند رجعة للمستوى`, RULES.migrationRetest, 'price');

  const fz = l.forensics;
  if (fz && !fz.error && !fz.tooMany && !fz.running) {
    const atLeast = fz.partial ? 'على الأقل ' : '';
    if (fz.devSold) { s -= 40; add('danger', 'المطوّر باع حصته: اطلع 100%', RULES.devSellOrder); }
    if (fz.mayhem) { s -= 5; add('warn', 'عملة Mayhem: المعروض مليارين ونصّه بإيد وكيل آلي بيشتري ويبيع أول 24 ساعة، فالتذبذب أعلى. النسب هون من المليار العام'); }
    if (fz.bundlePct >= 10) { s -= 25; add('danger', `محافظ مجمّعة اشترت ${atLeast}${fz.bundlePct.toFixed(1)}% بنفس بلوك الإنشاء (${fz.bundlers} محفظة)`, RULES.bundles); } else if (fz.bundlePct >= 5) { s -= 10; add('warn', `شراء مجمّع ${atLeast}${fz.bundlePct.toFixed(1)}% بنفس بلوك الإنشاء`, RULES.bundles); }
    if (fz.sniperPct > 15) { s -= 15; add('warn', `القنّاصون اشتروا ${atLeast}${fz.sniperPct.toFixed(1)}% بأول ${SNIPE_SLOTS} بلوكات وراح يبيعوا على المشترين`, RULES.snipers); }
    if (fz.top10Pct >= 30) { s -= 20; add('danger', `أعلى 10 حاملين معهم ${fz.top10Pct.toFixed(1)}% (الحد 30%)`); }
    // A partial read only bounds the shares from below, and an unread top 10 is
    // unknown: neither earns the clean-check bonus.
    const clean = !fz.devSold && !(fz.bundlePct >= 5) && !(fz.sniperPct > 15) && !(fz.top10Pct >= 30);
    if (clean && !fz.partial && Number.isFinite(fz.top10Pct)) { s += 10; add('good', 'فحص السلسلة ما لقى بنادل ولا قنّاصين كتير ولا تركّز'); } else if (clean && fz.bundlePartial === false && Number.isFinite(fz.top10Pct)) {
      s += 5;
      add('good', 'بلوك الإنشاء انقرأ كامل: ما في بنادل ولا تركّز (القنّاصين انقرأ جزء منهم)');
    } else if (clean) {
      add('info', fz.partial ? `فحص السلسلة ناقص (قرأ ${fz.read} من ${fz.read + fz.missing} عملية): النسب الحقيقية ممكن تكون أعلى` : 'ما قدرنا نقرأ أكبر الحاملين: التركّز مش معروف');
    }
  }

  // The meme safety screen (RugCheck and trench.bot), for a launch the chain
  // check could not measure. Its words: passed the screen, or failed in what.
  const sf = l.safety;
  if (sf?.level) {
    const two = (xs) => (xs || []).filter(Boolean).slice(0, 2).join(' ');
    if (sf.level === 'avoid') { s -= 30; add('danger', `فشلت في الفحص الأمني: ${two(sf.ar?.hard_red_flags)}`); } else if (sf.level === 'caution') { s -= 8; add('warn', `الفحص الأمني نبّه: ${two(sf.ar?.warnings)} ادخل بحجم صغير بس.`); } else if (sf.level === 'incomplete') {
      add('info', `الفحص الأمني ناقص: ما عرفنا ${(sf.ar?.unknown_required || []).slice(0, 3).map(fieldName).join('، ')}`);
    } else if (sf.level === 'passed') { s += 6; add('good', 'اجتازت الفحص الأمني (RugCheck)'); }
  }

  const score = Math.max(0, Math.min(100, Math.round(s)));
  const danger = flags.some((x) => x.level === 'danger');
  const verdict = danger ? 'danger' : score >= minScore ? 'promising' : score >= 50 ? 'watch' : 'weak';
  const order = { danger: 0, warn: 1, info: 2, good: 3 };
  flags.sort((a, b) => order[a.level] - order[b.level]);
  return { score, verdict, flags, stage, progress };
}

// Words for why a safety item is unknown.
export const CHECK_WHY_AR = {
  pending: 'لسا ما انفحص',
  failed: 'ما قدرنا نفحصه',
  partial: 'الفحص ناقص',
  unseen: 'ما شفنا إطلاقها',
  nodev: 'المطوّر مش معروف',
};

// Why an item that needs the on-chain check is unknown: the check has not run,
// it failed, it read only part of the first blocks, or the developer is unknown.
function unknownWhy(l, { dev = false, partial = false } = {}) {
  const raw = l.forensics;
  if (!raw || raw.running) return 'pending';
  if (raw.error || raw.tooMany) return 'failed';
  if (dev && !(raw.dev || l.creator)) return 'nodev';
  if (partial && raw.partial) return 'partial';
  return 'failed';
}

// What is known against the safety rules: true passed, false failed, null
// unknown, with the reason (a CHECK_WHY_AR key) in `why`.
export function checklist(l) {
  const fz = l.forensics && !l.forensics.error && !l.forensics.tooMany && !l.forensics.running ? l.forensics : null;
  const m = l.meta;
  const hasLinks = Boolean(m?.twitter || m?.telegram || m?.website || l.market?.links?.length);
  const dev = devBuyPct(l);
  const item = (ok, text, why) => (ok === null ? { ok, text, why } : { ok, text });
  const sold = fz?.devSold;
  return [
    item(l.metaStatus === 'ok' || l.market?.links?.length ? hasLinks : null, 'عنده تويتر أو تيليجرام أو موقع', l.metaStatus === 'pending' ? 'pending' : 'failed'),
    item(Number.isFinite(dev) ? dev <= 5 : fz && Number.isFinite(fz.devBoughtPct) ? fz.devBoughtPct <= 5 : null, 'المطوّر اشترى 5% أو أقل', unknownWhy(l, { dev: true, partial: true })),
    item(sold === true || sold === false ? !sold : null, 'المطوّر ما باع', unknownWhy(l, { dev: true, partial: true })),
    item(l.seen === 'created' ? l.creatorCount < 3 : null, 'ما شفنا من نفس المطوّر 3 إطلاقات اليوم', 'unseen'),
    item(l.seen === 'created' ? !(l.cloneCount >= 1) : null, 'ما شفنا نفس الاسم انطلق اليوم', 'unseen'),
    item(fz ? (fz.bundlePct >= 10 ? false : (fz.bundlePartial ?? fz.partial) ? null : true) : null, 'المحافظ المجمّعة أقل من 10%', unknownWhy(l, { partial: true })),
    item(fz ? (fz.sniperPct > 15 ? false : (fz.sniperPartial ?? fz.partial) ? null : true) : null, 'القنّاصون 15% أو أقل', unknownWhy(l, { partial: true })),
    item(fz && Number.isFinite(fz.top10Pct) ? fz.top10Pct < 30 : null, 'أعلى 10 حاملين أقل من 30%', unknownWhy(l)),
  ];
}

// --- plan ---------------------------------------------------------------------------

// Size and the entry and exit rules for the launch's stage. Levels are worked
// out from a price when one is given (an example, the user's entry decides).
export function launchPlan(l, s = {}, now = 0, price = NaN) {
  const stage = stageOf(l, now);
  const perTrade = ((s.accountUsd || 0) * (s.memeAllocPct || 0) * (s.memePerTradePct || 0)) / 10_000;
  const size = (perTrade * (Number.isFinite(s.launchSizePct) ? s.launchSizePct : 50)) / 100;
  const entry = [];
  if (stage === 'fresh' || stage === 'early') {
    entry.push({ text: 'ادخل بس إذا الفحص نظيف: حسابات حقيقية، المطوّر 5% أو أقل، وما في بنادل ولا تركّز' });
    entry.push({ text: 'لا تشتري الشمعة الخضراء: استنى رجعة 40-60% عن القمة المحلية مع رجوع الشراء' });
    entry.push({ text: 'حجم صغير: أغلب الإطلاقات بتروح للصفر، وتقريباً 1% بس بيتخرجوا', rule: RULES.fewGraduate });
  } else if (stage === 'running') {
    entry.push({ text: 'استنى تصحيح 40-60% عن القمة المحلية مع رجوع الشراء قبل ما تدخل' });
    entry.push({ text: 'حدّد الهدف والوقف قبل ما تضغط شراء' });
  } else if (stage === 'graduating') {
    entry.push({ text: 'متأخر لدخول جديد: كتير بيبيعوا عند التخرج. الأفضل تستنى هبوط ما بعد التخرج', rule: RULES.beforeMigration });
  } else if (stage === 'migrated') {
    entry.push({ text: 'بعد التخرج: اشتري لما يرجع السعر يختبر مستوى التخرج بعد ما ارتد', rule: RULES.migrationRetest });
  } else {
    entry.push({ text: 'واقفة: ما في اهتمام كافي، الأفضل تتجاهلها' });
  }
  const exits = [
    { mult: 2, text: 'عند 2x بيع النص: هيك سحبت رأس مالك والباقي ببلاش', rule: RULES.half2x },
    { mult: 4, text: 'عند 4x بيع ربع كمان، وخلّي الباقي يركب' },
  ];
  const stops = [
    { text: 'إذا باع المطوّر أو المحافظ الكبيرة: اطلع 100% فوراً', rule: RULES.devSellOrder },
    { text: 'وقف الخسارة −30% من سعر دخولك (الشائع بين −15% و−30%)' },
  ];
  if (stage !== 'migrated' && stage !== 'stalled') stops.push({ text: 'قرب التخرج (حوالي 90% من المنحنى): بيع جزء قبل ما يبيع القنّاصون', rule: RULES.beforeMigration });
  // A graduated coin is bought on the retest of its graduation level, so its
  // numbers start from that level; anything else starts from the given price.
  const grad = stage === 'migrated' ? gradPriceUsd(l.market?.solUsd) : NaN;
  let levels = null;
  if (grad > 0) {
    const above = price > 0 ? price / grad : NaN;
    levels = { anchor: 'graduation', entry: grad, x2: grad * 2, x4: grad * 4, stop: grad * 0.7, price: price > 0 ? price : NaN, above };
    if (above >= GRAD_ZONE) entry.push({ text: `السعر هلق ${above.toFixed(1)}x فوق مستوى التخرج: لا تطارد، استنى الرجعة`, rule: RULES.migrationRetest });
    else if (above >= 0.9) entry.push({ text: 'السعر قريب من مستوى التخرج هلق: استنى يرتد عنه ويثبت قبل ما تدخل' });
    else if (above > 0) entry.push({ text: 'السعر تحت مستوى التخرج: الدعم انكسر، لا تدخل إلا إذا رجع فوقه' });
  } else if (price > 0) levels = { anchor: 'price', entry: price, x2: price * 2, x4: price * 4, stop: price * 0.7 };
  return { stage, perTrade, size, entry, exits, stops, levels };
}

// --- news (DexScreener profiles and boosts) -------------------------------------

export function mergeNews(list, items, kind, at, max = 60) {
  const have = new Set(list.map((n) => n.key));
  const fresh = [];
  for (const it of Array.isArray(items) ? items : []) {
    if (it?.chainId !== 'solana' || !isAddress(it.tokenAddress)) continue;
    const key = `${kind}:${it.tokenAddress}`;
    if (have.has(key)) continue;
    have.add(key);
    const links = [];
    for (const x of it.links || []) { const url = safeUrl(x?.url); if (url) links.push({ type: str(x.type || x.label, 20) || 'link', url }); }
    fresh.push({ key, kind, mint: it.tokenAddress, description: str(it.description, 300), links, icon: safeUrl(it.icon), url: safeUrl(it.url), amount: num(it.totalAmount), at });
  }
  list.unshift(...fresh);
  if (list.length > max) list.length = max;
  return fresh;
}
