// Solana RPC reads for the launch radar: who bought in a token's first blocks,
// what its developer and largest holders hold, and what a followed wallet just
// bought. Read only: nothing here signs or sends a transaction.
import { fetchJSON } from './http.js';
import { forensicsFromChain, isLaunch, feePayer, walletDeltas, tokenAmount, isAddress, isOnCurve, base58Bytes, PUMP, SNIPE_SLOTS } from '../engines/radar.js';

export const PUBLIC_RPC = 'https://api.mainnet-beta.solana.com';
// Free public endpoints, tried in order. Solana's own refuses some networks
// (403) and limits busy ones (429); PublicNode answers browsers without a key.
export const PUBLIC_RPCS = [PUBLIC_RPC, 'https://solana-rpc.publicnode.com'];
let preferred = 0; // the public endpoint that answered last
let refusedAt = 0; // when Solana's own last refused this network
const STABLE = new Set([
  'So11111111111111111111111111111111111111112',
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
]);
// The newest transaction format this reads (v1, on mainnet since September 2026).
// It is a ceiling: older ones still come, but a node refuses (-32015) to give a
// newer one to a caller that does not say it takes it.
const TX_VERSION = 1;
const TX_OPTS = { encoding: 'jsonParsed', maxSupportedTransactionVersion: TX_VERSION, commitment: 'confirmed' };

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

// Codes that say the request itself is wrong: no other node would take it.
const BAD_REQUEST = new Set([-32600, -32601, -32602, -32700]);

// One JSON-RPC caller. With the user's own link it uses only that link;
// otherwise it moves to the next public endpoint when one refuses, is busy,
// cannot be reached or answers that it cannot serve this (a node that is behind
// or keeps no old transactions), and keeps using the one that answered. With
// `orNull`, a null answer is also asked of the next endpoint. Only Solana's own
// keeps the whole history, so an `archive` question goes there first, unless it
// refused this network lately, and is waited for when it is busy: the others
// would only say they do not have it. `note` hears why an endpoint did not
// answer. `background` reads have their own, slower pace.
export function rpcClient(rpcUrl = '', { background = false } = {}) {
  const custom = typeof rpcUrl === 'string' && /^https:\/\//i.test(rpcUrl.trim()) ? rpcUrl.trim() : '';
  let id = 0;
  const call = async (url, method, params, retries) => {
    id += 1;
    const r = await fetchJSON(url, { source: 'solana-rpc', limiter: custom ? 'solanaCustom' : background ? 'solanaBack' : 'solana', method: 'POST', body: { jsonrpc: '2.0', id, method, params }, timeoutMs: 20000, retries });
    if (r?.error) throw Object.assign(new Error(`RPC ${method}: ${r.error.message || r.error.code}`), { rpcError: true, code: Number(r.error.code) });
    return r?.result;
  };
  return async (method, params, { orNull = false, archive = false, note = null } = {}) => {
    if (custom) {
      try { return await call(custom, method, params, 2); } catch (e) { note?.(e); throw e.rpcError ? e : rpcFailure(e, true); }
    }
    let last = null;
    let empty = false;
    const from = archive && Date.now() - refusedAt > 30 * 60_000 ? 0 : preferred;
    for (let k = 0; k < PUBLIC_RPCS.length; k++) {
      const i = (from + k) % PUBLIC_RPCS.length;
      try {
        const out = await call(PUBLIC_RPCS[i], method, params, k === PUBLIC_RPCS.length - 1 || (archive && i === 0) ? 2 : 0);
        if (orNull && (out === null || out === undefined)) { empty = true; continue; }
        if (!archive) preferred = i;
        return out;
      } catch (e) {
        if (e.rpcError && BAD_REQUEST.has(e.code)) throw e;
        if (i === 0 && (e.status === 401 || e.status === 403)) refusedAt = Date.now();
        note?.(e);
        last = e;
      }
    }
    if (empty) return null;
    throw last?.rpcError ? last : rpcFailure(last, false);
  };
}
export const resetRpcPreference = () => { preferred = 0; refusedAt = 0; };

// --- the bonding curve's address ----------------------------------------------

const PUMP_PROGRAM = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function toBase58(bytes) {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let out = '';
  while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; }
  for (const b of bytes) { if (b !== 0) break; out = `1${out}`; }
  return out;
}

// The address pump.fun derives for a coin's bonding curve. All trading before
// graduation touches it and nothing after does, so a busy graduated coin's first
// blocks are a few pages back on this address, however many trades came later.
const curves = new Map();
export async function pumpCurve(mint) {
  if (!/pump$/.test(mint || '') || !isAddress(mint) || !globalThis.crypto?.subtle) return '';
  if (curves.has(mint)) return curves.get(mint);
  const text = new TextEncoder();
  const head = [...text.encode('bonding-curve'), ...base58Bytes(mint)];
  const tail = [...base58Bytes(PUMP_PROGRAM), ...text.encode('ProgramDerivedAddress')];
  let out = '';
  for (let bump = 255; bump >= 0 && !out; bump--) {
    const h = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', Uint8Array.from([...head, bump, ...tail])));
    const a = toBase58(h);
    if (isOnCurve(a) === false) out = a;
  }
  if (curves.size > 2000) curves.clear();
  curves.set(mint, out);
  return out;
}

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
// `via` pages another address's history instead of the token's (its bonding
// curve, for a coin that has graduated). A transaction a node could not give is
// asked for again, `rounds` times in all. The bundle's accounts are then read as
// they are now: what was bought together matters less once it has been sold.
export async function launchForensics(mint, { dev = '', curve = '', migrated = false, devBuyTokens = NaN, supply = NaN, rpcUrl = '', maxTx = 20, pages = 3, earlySigs = null, via = '', rounds = 2, retryMs = 1200, now = Date.now } = {}) {
  if (!isAddress(mint)) throw new Error('عنوان العملة غير صالح');
  const rpc = rpcClient(rpcUrl);
  const address = isAddress(via) ? via : mint;
  const sigs = [];
  if (Array.isArray(earlySigs) && earlySigs.length) {
    sigs.push(...earlySigs);
  } else {
    let before;
    for (let p = 0; p < pages; p++) {
      const page = await rpc('getSignaturesForAddress', [address, before ? { limit: 1000, before, commitment: 'confirmed' } : { limit: 1000, commitment: 'confirmed' }]);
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
  for (let round = 0; round < Math.max(1, rounds); round++) {
    const left = early.filter((s) => !txs[s.signature]);
    if (!left.length) break;
    if (round) await new Promise((r) => setTimeout(r, retryMs));
    for (const s of left) {
      try { txs[s.signature] = await rpc('getTransaction', [s.signature, TX_OPTS], { orNull: true }); } catch { /* counted as missing */ }
    }
  }
  const launch = txs[early[0]?.signature];
  if (launch && !isLaunch(launch, mint)) return { ...NOT_LAUNCH, checkedAt: now() };
  const devAddr = dev || feePayer(launch);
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
  const out = forensicsFromChain({ sigs: ok, txs, mint, dev: devAddr, curve: curve || (address === mint ? '' : address), largest, owners, devBalance, devBuyTokens, migrated, supply: total });
  if (!out.error && out.bundleAccounts?.length) {
    const left = await heldNow(mint, out.bundleAccounts, rpc);
    if (left !== null) out.bundleNowPct = Math.min(out.bundlePct, (left / (out.mayhem ? PUMP.supply : total)) * 100);
  } else if (!out.error && out.bundlePct === 0) out.bundleNowPct = 0;
  return { ...out, checkedAt: now() };
}

// Tokens of `mint` still in these token accounts. A closed account holds none;
// null when the node did not answer.
export async function heldNow(mint, accounts, rpc = rpcClient()) {
  const want = [...new Set((accounts || []).filter(isAddress))].slice(0, 100);
  if (!want.length) return null;
  try {
    const r = await rpc('getMultipleAccounts', [want, { encoding: 'jsonParsed', commitment: 'confirmed' }]);
    if (!Array.isArray(r?.value)) return null;
    return r.value.reduce((s, v) => {
      const i = v?.data?.parsed?.info;
      return s + (i && (!i.mint || i.mint === mint) ? tokenAmount(i.tokenAmount) : 0);
    }, 0);
  } catch { return null; }
}

const NOT_LAUNCH = { error: 'أول عملية لقيناها مش إطلاق العملة، فما بنعرف مين اشترى معه', why: 'not the launch' };
const SLOT_MS = 400;

// What a failed answer said, short enough for a log line.
const saidBy = (e, before = 'no answer') => String(e?.status || e?.code || e?.message || before).slice(0, 40);

// A block a few minutes after `atMs`, and signatures from it. History can be
// paged from any signature, so a busy coin's launch is then one page away
// instead of dozens. Slots have no fixed length: each guess measures the pace
// for the next one. { why } when that time is too recent or the node does not say.
async function blockAfter(atMs, rpc, now) {
  let said = 'no answer';
  const opts = { archive: true, note: (e) => { said = saidBy(e, said); } };
  const target = atMs + 3 * 60_000;
  let from = { slot: await rpc('getSlot', [{ commitment: 'confirmed' }]).catch(() => 0), at: now() };
  if (!(from.slot > 0)) return { why: 'no slot' };
  if (!(target < from.at)) return { why: 'just launched' };
  let pace = SLOT_MS;
  for (let k = 0; k < 6; k++) {
    let slot = Math.max(1, from.slot - Math.round((from.at - target) / pace));
    let at = NaN;
    // A skipped slot has no time: the next one is asked.
    for (let skip = 0; skip < 4 && !(at > 0); skip++) {
      if (skip) slot += 1;
      try { at = 1000 * Number(await rpc('getBlockTime', [slot], opts)); } catch { /* skipped */ }
    }
    if (!(at > 0)) return { why: `no block time: ${said}` };
    if (at >= atMs + 60_000 && at <= atMs + 6 * 60_000) {
      const block = await rpc('getBlock', [slot, { transactionDetails: 'signatures', rewards: false, maxSupportedTransactionVersion: TX_VERSION, commitment: 'confirmed' }], opts).catch(() => null);
      const all = block?.signatures || [];
      // Some nodes keep no votes, and any one of these may be a vote.
      const signatures = [...new Set([all[0], all[all.length >> 1], all[all.length - 1]])].filter(Boolean);
      return signatures.length ? { signatures, slot } : { why: `no block: ${said}` };
    }
    const moved = from.slot - slot;
    if (Math.abs(moved) > 1000) pace = Math.min(1000, Math.max(100, (from.at - at) / moved));
    from = { slot, at };
  }
  return { why: 'time not found' };
}

// The oldest slot of an address's history, paging back from `before`, or from
// now. `reached` is false when the pages ran out first.
async function oldestSlot(address, rpc, { pages, before = '' }) {
  let first = [];
  let seen = 0;
  for (let p = 0; p < pages; p++) {
    const page = await rpc('getSignaturesForAddress', [address, { limit: 1000, ...(before ? { before } : {}), commitment: 'confirmed' }], { archive: true });
    if (!Array.isArray(page) || !page.length) return { first, seen, reached: true };
    seen += page.length;
    // Only the oldest slot read so far matters.
    const all = [...first, ...page.filter((s) => s && !s.err && Number.isFinite(s.slot))];
    const slot = Math.min(...all.map((s) => s.slot));
    first = all.filter((s) => s.slot === slot);
    if (page.length < 1000) return { first, seen, reached: true };
    before = page[page.length - 1].signature;
  }
  return { first, seen, reached: false };
}

// Who bought in the very block a coin was created in, and what they still hold,
// for a coin that has been trading for a while. Read through its bonding curve
// (which stops trading at graduation) when it has one: only the first slot, the
// one question needs. With `createdAt` it starts from a block just after that
// time instead of from now. { tooMany } when the launch is too many pages back;
// an error when the oldest transaction found is not the launch, because a node
// that keeps no old history would otherwise read as a clean start.
export async function firstBlock(mint, { rpcUrl = '', createdAt = NaN, background = true, pages = 12, maxTx = 24, retryMs = 1500, now = Date.now } = {}) {
  if (!isAddress(mint)) throw new Error('عنوان العملة غير صالح');
  const rpc = rpcClient(rpcUrl, { background });
  const curve = await pumpCurve(mint);
  const address = curve || mint;
  let h = null;
  const from = createdAt > 0 ? await blockAfter(createdAt, rpc, now) : { why: 'launch time unknown' };
  for (const before of from.signatures || []) {
    h = await oldestSlot(address, rpc, { pages, before }).catch(() => null);
    if (h?.first.length && h.first[0].slot < from.slot) break;
    h = null;
  }
  const jumped = Boolean(h);
  // Nothing older than that block: the time was wrong, so read from now.
  if (!h) h = await oldestSlot(address, rpc, { pages });
  const { first, seen, reached } = h;
  if (seen && !reached) return { tooMany: true, jumped, txCount: seen, why: `too many trades ${jumped ? 'before its launch time' : `from now, ${from.why || 'nothing before its launch time'}`}`, checkedAt: now() };
  if (!first.length) return { error: 'ما لقينا عمليات لهاي العملة', why: 'nothing on the chain', checkedAt: now() };
  const txs = {};
  let said = 'no answer';
  const note = (e) => { said = saidBy(e, said); };
  const read = async (s) => {
    try { txs[s.signature] = await rpc('getTransaction', [s.signature, TX_OPTS], { orNull: true, archive: true, note }); } catch (e) { note(e); }
    return txs[s.signature];
  };
  const pause = () => new Promise((r) => setTimeout(r, retryMs));
  // The launch first: it is the oldest, so the last one here, and without it
  // the rest of its block says nothing.
  const own = first[first.length - 1];
  if (!(await read(own))) { await pause(); await read(own); }
  const launch = txs[own.signature];
  if (!launch) return { error: 'ما قدرنا نقرأ عملية الإطلاق نفسها، جرّب بعد شوي', why: `launch not read: ${said}`, soon: true, checkedAt: now() };
  if (!isLaunch(launch, mint)) return { ...NOT_LAUNCH, checkedAt: now() };
  for (let round = 0; round < 2; round++) {
    const left = first.slice(-maxTx).filter((s) => !txs[s.signature]);
    if (!left.length) break;
    if (round) await pause();
    for (const s of left) await read(s);
  }
  let supply = PUMP.supply;
  try { supply = tokenAmount((await rpc('getTokenSupply', [mint]))?.value) || PUMP.supply; } catch { /* the pump.fun billion */ }
  const out = forensicsFromChain({ sigs: first, txs, mint, curve, supply });
  if (out.error) return { ...out, checkedAt: now() };
  let nowPct = out.bundlePct === 0 ? 0 : NaN;
  if (out.bundleAccounts.length) {
    const left = await heldNow(mint, out.bundleAccounts, rpc);
    if (left !== null) nowPct = Math.min(out.bundlePct, (left / (out.mayhem ? PUMP.supply : supply)) * 100);
  }
  return { bundlePct: out.bundlePct, bundleNowPct: nowPct, bundlers: out.bundlers, accounts: out.bundleAccounts, partial: out.bundlePartial, supply: out.mayhem ? PUMP.supply : supply, dev: out.dev, checkedAt: now() };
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
