// Solana RPC reads for the launch radar: who bought in a token's first blocks,
// what its developer and largest holders hold, and what a followed wallet just
// bought. Read only: nothing here signs or sends a transaction.
import { fetchJSON } from './http.js';
import { forensicsFromChain, feePayer, walletDeltas, tokenAmount, isAddress, PUMP } from '../engines/radar.js';

export const PUBLIC_RPC = 'https://api.mainnet-beta.solana.com';
const STABLE = new Set([
  'So11111111111111111111111111111111111111112',
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
]);
const TX_OPTS = { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' };

export function rpcClient(rpcUrl = '') {
  const custom = typeof rpcUrl === 'string' && /^https:\/\//i.test(rpcUrl.trim()) ? rpcUrl.trim() : '';
  const url = custom || PUBLIC_RPC;
  const limiter = custom ? 'solanaCustom' : 'solana';
  let id = 0;
  return async (method, params) => {
    id += 1;
    const r = await fetchJSON(url, { source: 'solana-rpc', limiter, method: 'POST', body: { jsonrpc: '2.0', id, method, params }, timeoutMs: 20000 });
    if (r?.error) throw new Error(`RPC ${method}: ${r.error.message || r.error.code}`);
    return r?.result;
  };
}

// The first blocks of a young token. Works while the token has fewer than about
// `pages` × 1000 transactions; an older or busier one answers { tooMany }.
// `supply` is the token's total supply in whole tokens. A pump.fun launch always
// has 1e9; for any other token it is read from the chain.
export async function launchForensics(mint, { dev = '', curve = '', migrated = false, devBuyTokens = NaN, supply = NaN, rpcUrl = '', maxTx = 20, pages = 3, now = Date.now } = {}) {
  if (!isAddress(mint)) throw new Error('عنوان العملة غير صالح');
  const rpc = rpcClient(rpcUrl);
  const sigs = [];
  let before;
  for (let p = 0; p < pages; p++) {
    const page = await rpc('getSignaturesForAddress', [mint, before ? { limit: 1000, before } : { limit: 1000 }]);
    if (!Array.isArray(page) || !page.length) break;
    sigs.push(...page);
    if (page.length < 1000) break;
    if (p === pages - 1) return { tooMany: true, txCount: sigs.length, checkedAt: now() };
    before = page[page.length - 1].signature;
  }
  const ok = sigs.filter((s) => s && !s.err && Number.isFinite(s.slot));
  if (!ok.length) return { error: 'ما لقينا عمليات لهاي العملة بعد', checkedAt: now() };
  const first = Math.min(...ok.map((s) => s.slot));
  const early = ok.filter((s) => s.slot <= first + 3).reverse().slice(0, maxTx);
  const txs = {};
  for (const s of early) {
    try { txs[s.signature] = await rpc('getTransaction', [s.signature, TX_OPTS]); } catch { /* counted as missing */ }
  }
  const devAddr = dev || feePayer(txs[early[0]?.signature]);
  let devBalance = NaN;
  if (devAddr) {
    try {
      const r = await rpc('getTokenAccountsByOwner', [devAddr, { mint }, { encoding: 'jsonParsed' }]);
      devBalance = (r?.value || []).reduce((sum, a) => sum + tokenAmount(a?.account?.data?.parsed?.info?.tokenAmount), 0);
    } catch { /* unknown */ }
  }
  let largest = [];
  const owners = {};
  try {
    const r = await rpc('getTokenLargestAccounts', [mint, { commitment: 'confirmed' }]);
    largest = (r?.value || []).map((a) => ({ address: a.address, amount: tokenAmount(a) }));
    const top = largest.slice(0, 12).map((a) => a.address);
    if (top.length) {
      const accs = await rpc('getMultipleAccounts', [top, { encoding: 'jsonParsed' }]);
      (accs?.value || []).forEach((v, i) => {
        const o = v?.data?.parsed?.info?.owner;
        if (o) owners[top[i]] = o;
      });
    }
  } catch { /* concentration unknown */ }
  let total = supply;
  if (!(total > 0)) {
    try { total = tokenAmount((await rpc('getTokenSupply', [mint]))?.value); } catch { /* the pump.fun supply below */ }
    if (!(total > 0)) total = PUMP.supply;
  }
  return { ...forensicsFromChain({ sigs: ok, txs, mint, dev: devAddr, curve, largest, owners, devBalance, devBuyTokens, migrated, supply: total }), checkedAt: now() };
}

// Tokens a wallet received since its last seen signature. The first call for a
// wallet (`init`) only records where it is, so old buys never alert.
export async function walletBuys(wallet, { since = '', init = false, rpcUrl = '', limit = 6, maxTx = 3 } = {}) {
  const rpc = rpcClient(rpcUrl);
  const sigs = (await rpc('getSignaturesForAddress', [wallet, { limit }])) || [];
  const latest = sigs[0]?.signature || since;
  if (init) return { latest, buys: [] };
  const fresh = [];
  for (const s of sigs) {
    if (s.signature === since) break;
    if (!s.err) fresh.push(s);
  }
  const buys = [];
  for (const s of fresh.slice(0, maxTx)) {
    let tx;
    try { tx = await rpc('getTransaction', [s.signature, TX_OPTS]); } catch { continue; }
    for (const [mint, d] of walletDeltas(tx, wallet)) {
      if (d > 0 && !STABLE.has(mint)) buys.push({ wallet, mint, amount: d, signature: s.signature, at: Number.isFinite(s.blockTime) ? s.blockTime * 1000 : 0 });
    }
  }
  return { latest, buys };
}
