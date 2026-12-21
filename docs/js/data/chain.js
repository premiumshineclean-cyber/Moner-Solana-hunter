// Solana RPC reads for the launch radar: who bought in a token's first blocks,
// what its developer and largest holders hold, and what a followed wallet just
// bought. Read only: nothing here signs or sends a transaction.
import { fetchJSON } from './http.js';
import { forensicsFromChain, feePayer, walletDeltas, tokenAmount, isAddress, PUMP, SNIPE_SLOTS } from '../engines/radar.js';

export const PUBLIC_RPC = 'https://api.mainnet-beta.solana.com';
// Free public endpoints, tried in order. Solana's own refuses some networks
// (403) and limits busy ones (429); PublicNode answers browsers without a key.
export const PUBLIC_RPCS = [PUBLIC_RPC, 'https://solana-rpc.publicnode.com'];
let preferred = 0; // the public endpoint that answered last
const STABLE = new Set([
  'So11111111111111111111111111111111111111112',
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
]);
const TX_OPTS = { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' };

const RPC_HELP = 'حط رابط RPC خاص (مثلاً من Helius) من المزيد ← الإعدادات ← مفاتيح اختيارية';

// What went wrong, in words the user can act on.
export function rpcFailure(e, custom = false) {
  const st = e?.status;
  if (custom) {
    if (st === 401 || st === 403) return new Error(`رابط RPC الخاص رفض الطلب (${st}): تأكد من الرابط والمفتاح`);
    if (st === 429) return new Error('رابط RPC الخاص مشغول (429): جرّب بعد دقيقة');
    return new Error(`ما قدرنا نوصل لرابط RPC الخاص${e?.message ? ` (${e.message})` : ''}`);
  }
  if (st === 401 || st === 403) return new Error(`روابط Solana العامة رفضت الطلب من شبكتك (${st}). ${RPC_HELP}`);
  if (st === 429) return new Error(`روابط Solana العامة مشغولة (429): جرّب بعد دقيقة، أو ${RPC_HELP}`);
  return new Error(`ما قدرنا نوصل لروابط Solana العامة${e?.message ? ` (${e.message})` : ''}. ${RPC_HELP}`);
}

// One JSON-RPC caller. With the user's own link it uses only that link;
// otherwise it moves to the next public endpoint when one refuses, is busy or
// cannot be reached, and keeps using the one that answered.
export function rpcClient(rpcUrl = '') {
  const custom = typeof rpcUrl === 'string' && /^https:\/\//i.test(rpcUrl.trim()) ? rpcUrl.trim() : '';
  let id = 0;
  const call = async (url, method, params, retries) => {
    id += 1;
    const r = await fetchJSON(url, { source: 'solana-rpc', limiter: custom ? 'solanaCustom' : 'solana', method: 'POST', body: { jsonrpc: '2.0', id, method, params }, timeoutMs: 20000, retries });
    if (r?.error) throw Object.assign(new Error(`RPC ${method}: ${r.error.message || r.error.code}`), { rpcError: true });
    return r?.result;
  };
  return async (method, params) => {
    if (custom) {
      try { return await call(custom, method, params, 2); } catch (e) { throw e.rpcError ? e : rpcFailure(e, true); }
    }
    let last = null;
    for (let k = 0; k < PUBLIC_RPCS.length; k++) {
      const i = (preferred + k) % PUBLIC_RPCS.length;
      try {
        const out = await call(PUBLIC_RPCS[i], method, params, k === PUBLIC_RPCS.length - 1 ? 2 : 0);
        preferred = i;
        return out;
      } catch (e) {
        if (e.rpcError) throw e; // the node answered: the request itself failed
        last = e;
      }
    }
    throw rpcFailure(last, false);
  };
}
export const resetRpcPreference = () => { preferred = 0; };

// A token's first blocks, read a few seconds after its creation while it still
// has few transactions: the signatures of the creation slot and the next
// SNIPE_SLOTS slots, newest first. The read is complete only when it reaches
// the creation: a full page, or one without the creation transaction (when its
// signature is known), is not.
export async function earlySignatures(mint, { creation = '', rpcUrl = '', pages = 3 } = {}) {
  if (!isAddress(mint)) throw new Error('عنوان العملة غير صالح');
  const rpc = rpcClient(rpcUrl);
  // Newest first: page back until a page is not full, which means the token's
  // first trade is in it, or the pages run out.
  const all = [];
  let before;
  let reached = false;
  for (let p = 0; p < Math.max(1, pages); p++) {
    const page = await rpc('getSignaturesForAddress', [mint, before ? { limit: 1000, before, commitment: 'confirmed' } : { limit: 1000, commitment: 'confirmed' }]);
    if (!Array.isArray(page) || !page.length) {
      reached = all.length > 0;
      break;
    }
    all.push(...page);
    if (page.length < 1000) {
      reached = true;
      break;
    }
    before = page[page.length - 1].signature;
  }
  const none = (reason) => ({ complete: false, early: [], reason });
  if (all.length && !reached) return none('busy');
  // Nothing yet, or no creation in it: the node has not caught up with the token.
  if (!all.length || (creation && !all.some((s) => s?.signature === creation))) return none('missing');
  const ok = all.filter((s) => s && !s.err && Number.isFinite(s.slot));
  if (!ok.length) return none('missing');
  const first = Math.min(...ok.map((s) => s.slot));
  const early = ok.filter((s) => s.slot <= first + SNIPE_SLOTS).map((s) => ({ signature: s.signature, slot: s.slot, err: null }));
  return { complete: true, early, reason: 'ok' };
}

// The first blocks of a young token. With `earlySigs` (from earlySignatures) it
// reads only those; otherwise it pages back through the token's history, which
// works while the token has fewer than about `pages` × 1000 transactions: an
// older or busier one answers { tooMany }. The supply is read from the chain
// (a Mayhem coin starts with 2e9); `supply` is used only when it does not answer.
export async function launchForensics(mint, { dev = '', curve = '', migrated = false, devBuyTokens = NaN, supply = NaN, rpcUrl = '', maxTx = 20, pages = 3, earlySigs = null, now = Date.now } = {}) {
  if (!isAddress(mint)) throw new Error('عنوان العملة غير صالح');
  const rpc = rpcClient(rpcUrl);
  const sigs = [];
  if (Array.isArray(earlySigs) && earlySigs.length) {
    sigs.push(...earlySigs);
  } else {
    let before;
    for (let p = 0; p < pages; p++) {
      const page = await rpc('getSignaturesForAddress', [mint, before ? { limit: 1000, before, commitment: 'confirmed' } : { limit: 1000, commitment: 'confirmed' }]);
      if (!Array.isArray(page) || !page.length) break;
      sigs.push(...page);
      if (page.length < 1000) break;
      if (p === pages - 1) return { tooMany: true, txCount: sigs.length, checkedAt: now() };
      before = page[page.length - 1].signature;
    }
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
  let total = NaN;
  try { total = tokenAmount((await rpc('getTokenSupply', [mint]))?.value); } catch { /* the fallback below */ }
  if (!(total > 0)) total = supply > 0 ? supply : PUMP.supply;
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
