// The block a coin was launched in, read long after: jumping to its launch
// time, refusing a history that is cut, and the server's book of readings.
import './mock-api.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setFetch } from '../docs/js/data/http.js';
import { firstBlock, launchForensics, rpcClient, resetRpcPreference } from '../docs/js/data/chain.js';
import { isLaunch } from '../docs/js/engines/radar.js';
import { launchedAt } from '../docs/js/engines/facts.js';
import { fieldName } from '../docs/js/engines/memeSafety.js';
import { createBundleBook, BUNDLE } from '../monitor/bundles.mjs';
import { createHunter } from '../monitor/hunter.mjs';

const HOUR = 3_600_000;
const RPC = 'https://rpc.example/';
const good = globalThis.MOCK_LAUNCHES.find((x) => x.key === 'good');
const base = globalThis.createMockFetch();
const answer = (b, body) => new Response(JSON.stringify({ jsonrpc: '2.0', id: b.id, ...body }), { status: 200 });

// A coin launched `launch` ms ago with `trades` trades since, on a chain whose
// slots do not last the 400 ms the search starts from.
function chainOf({ launch = 30 * HOUR, trades = 14_000, pace = 368, cut = 0, skipped = () => false, birth = null, votes = false } = {}) {
  const now = Date.now();
  const TIP = 400_000_000;
  const born = TIP - Math.round(launch / pace);
  const all = [];
  for (let i = trades; i > 0; i--) all.push({ signature: `t${i}`, slot: born + i * 3, err: null });
  for (const s of [...good.bundle.map((_, i) => `good-b${i}`).reverse(), 'good-create']) all.push({ signature: s, slot: born, err: null });
  const list = cut ? all.slice(0, -cut) : all;
  const calls = [];
  const fetch = async (url, init) => {
    const b = init?.body ? JSON.parse(init.body) : null;
    if (!b?.method) return base(url, init);
    calls.push(b.method);
    const [a0, a1] = b.params;
    if (b.method === 'getSlot') return answer(b, { result: TIP });
    if (b.method === 'getBlockTime') return skipped(a0) ? answer(b, { error: { code: -32007, message: 'skipped' } }) : answer(b, { result: Math.floor((now - (TIP - a0) * pace) / 1000) });
    if (b.method === 'getBlock' && a1.maxSupportedTransactionVersion >= 1) return answer(b, { result: { blockTime: 1, signatures: votes ? [`w${a0}`, `v${a0}`, `w${a0}b`] : [`v${a0}`, `w${a0}`] } });
    if (b.method === 'getSignaturesForAddress') {
      const v = /^v(\d+)$/.exec(a1.before || '');
      if (/^w/.test(a1.before || '')) return answer(b, { result: [] }); // a vote this node does not keep
      const from = v ? list.findIndex((s) => s.slot < Number(v[1])) : a1.before ? list.findIndex((s) => s.signature === a1.before) + 1 : 0;
      return answer(b, { result: from < 0 ? [] : list.slice(from, from + a1.limit) });
    }
    // As mainnet answers for a v1 transaction, unless the caller says it takes them.
    if (/^get(Transaction|Block)$/.test(b.method) && !(a1.maxSupportedTransactionVersion >= 1)) return answer(b, { error: { code: -32015, message: 'Transaction version (1) is not supported by the requesting client.' } });
    if (b.method === 'getTransaction' && birth && a0 === 'good-create') return answer(b, { result: birth });
    if (b.method === 'getTransaction' && /^t\d+$/.test(a0)) return base(url, { ...init, body: JSON.stringify({ ...b, params: ['good-n1', a1] }) });
    return base(url, init);
  };
  return { fetch, calls, createdAt: now - launch };
}
const reading = async (chain, opts) => {
  setFetch(chain.fetch);
  try { return await firstBlock(good.mint, { rpcUrl: RPC, retryMs: 1, ...opts }); } finally { setFetch(globalThis.createMockFetch()); }
};

test('a busy coin is read from its launch time, not given up on', async () => {
  const c = chainOf({ skipped: (slot) => slot % 2 === 1 });
  const far = await reading(c, {});
  assert.deepEqual([far.tooMany, far.why], [true, 'too many trades from now, launch time unknown'], 'its launch is more than 12 pages back');
  c.calls.length = 0;
  const r = await reading(c, { createdAt: c.createdAt });
  assert.equal(r.error, undefined);
  assert.ok(Math.abs(r.bundlePct - 2.5) < 1e-9 && Math.abs(r.bundleNowPct - 1.25) < 1e-9, `${r.bundlePct} / ${r.bundleNowPct}`);
  assert.equal(r.partial, false);
  assert.equal(c.calls.filter((m) => m === 'getSignaturesForAddress').length, 1);
  assert.ok(c.calls.length <= 18, `${c.calls.length} calls`);
});

test('a block whose first signature the node does not keep still leads to the launch', async () => {
  const c = chainOf({ votes: true });
  const r = await reading(c, { createdAt: c.createdAt });
  assert.ok(Math.abs(r.bundlePct - 2.5) < 1e-9, JSON.stringify(r));
});

test('when the jump fails, the log says at which step', async () => {
  const c = chainOf();
  const without = (method) => ({ ...c, fetch: async (url, init) => (JSON.parse(init.body).method === method ? answer(JSON.parse(init.body), { error: { code: -32004, message: 'no' } }) : c.fetch(url, init)) });
  assert.equal((await reading(without('getBlock'), { createdAt: c.createdAt })).why, 'too many trades from now, no block: -32004');
  const r = await reading(without('getBlockTime'), { createdAt: c.createdAt });
  assert.equal(r.why, 'too many trades from now, no block time: -32004');
  let t = Date.now();
  let reads = 0;
  const book = createBundleBook({ now: () => t, read: async (m) => { reads += 1; return m === 'lost' ? r : { tooMany: true, jumped: true, why: 'too many trades before its launch time' }; }, held: async () => 1, log: { log() {}, warn() {} } });
  const ask = () => book.fill(['lost', 'old'], { born: () => 1 });
  await ask();
  await ask();
  assert.equal(reads, 2, 'neither at once');
  t += BUNDLE.retryMs;
  await ask();
  assert.equal(reads, 3, 'a failed jump is tried again, a launch really too far back is not');
});

test('a wrong launch time costs a few reads, never a wrong answer', async () => {
  const c = chainOf({ trades: 500 });
  const early = await reading(c, { createdAt: c.createdAt - 5 * HOUR });
  assert.ok(Math.abs(early.bundlePct - 2.5) < 1e-9, 'nothing is older than that block, so it reads from now');
  const late = await reading(c, { createdAt: c.createdAt + 2 * HOUR });
  assert.ok(Math.abs(late.bundlePct - 2.5) < 1e-9, 'a graduation time only starts a little later');
});

test('a history that starts in the middle is not a clean launch', async () => {
  const c = chainOf({ trades: 500, cut: good.bundle.length + 1 });
  const r = await reading(c, {});
  assert.equal(r.bundlePct, undefined);
  assert.equal(r.why, 'not the launch');
  setFetch(c.fetch);
  try {
    assert.match((await launchForensics(good.mint, { rpcUrl: RPC, retryMs: 1 })).error, /مش إطلاق/);
  } finally { setFetch(globalThis.createMockFetch()); }
});

test('a coin minted to a wallet before it had a pool has no launch block to judge', async () => {
  const bal = (owner, amount) => ({ mint: good.mint, owner, uiTokenAmount: { uiAmount: amount, uiAmountString: String(amount), decimals: 6, amount: String(amount * 1e6) } });
  const birth = { transaction: { message: { accountKeys: [{ pubkey: good.dev, signer: true }] } }, meta: { err: null, preTokenBalances: [], postTokenBalances: [bal(good.dev, 1e9)] } };
  assert.equal(isLaunch(birth, good.mint), false);
  assert.equal((await reading(chainOf({ trades: 20, birth }), {})).why, 'not the launch');
});

test('history is asked of the node that keeps it, unless that one refuses', async () => {
  resetRpcPreference();
  const asked = [];
  let status = 429;
  setFetch(async (url, init) => {
    const b = JSON.parse(init.body);
    const own = url.includes('mainnet-beta');
    asked.push(own ? 'solana' : 'other');
    return own && (b.method === 'getSlot' || status === 403) ? new Response('{}', { status }) : answer(b, { result: 7 });
  });
  try {
    const rpc = rpcClient();
    await rpc('getSlot', []);
    await rpc('getBalance', []);
    await rpc('getBlockTime', [1], { archive: true });
    assert.deepEqual(asked.splice(0), ['solana', 'other', 'other', 'solana']);
    status = 403;
    await rpc('getBlockTime', [1], { archive: true });
    await rpc('getBlockTime', [2], { archive: true });
    assert.deepEqual(asked, ['solana', 'other', 'other'], 'a refusal is remembered');
  } finally {
    resetRpcPreference();
    setFetch(globalThis.createMockFetch());
  }
});

test('the book drops what an older reader wrote and says why a reading failed', async () => {
  let t = Date.now();
  const file = join(mkdtempSync(join(tmpdir(), 'book-')), 'bundles.json');
  writeFileSync(file, JSON.stringify({ old: { bought: 0, now: 0, accounts: [], at: t }, lost: { failAt: t, tooMany: true } }));
  const lines = [];
  const asked = [];
  const read = async (mint, o) => {
    asked.push(`${mint} ${o.createdAt > 0}`);
    return mint === 'busy' && !(o.createdAt > 0) ? { tooMany: true } : mint === 'cut' ? { error: 'x', why: 'not the launch' } : { bundlePct: 3, bundleNowPct: 1, accounts: ['a'], supply: 100, partial: false };
  };
  const book = createBundleBook({ file, now: () => t, read, held: async () => 1, log: { log: (x) => lines.push(x), warn() {} } });
  assert.equal(book.facts('old'), null, 'a reading made before the launch check');
  assert.deepEqual(book.recent(t), {});
  await book.fill(['old', 'lost', 'busy', 'cut']);
  assert.deepEqual(asked.splice(0), ['old false', 'lost false', 'busy false', 'cut false'], 'an old failure is tried again at once');
  assert.equal(lines[0], 'first blocks: 2 read, 0 refreshed, 2 failed (1 too many trades, 1 not the launch)');
  t += 60_000;
  await book.fill(['busy', 'cut'], { born: () => t - HOUR });
  assert.deepEqual(asked, ['busy true'], 'its launch time is worth another try; a cut history waits');
  assert.equal(book.facts('busy').bundled, 1);
});

// Solana's own node answers a transaction on its third try, or never; the other
// one keeps no old transactions.
async function readPublic(answersAt) {
  resetRpcPreference();
  const c = chainOf({ trades: 300 });
  const tries = {};
  setFetch(async (url, init) => {
    const b = JSON.parse(init.body);
    if (b.method !== 'getTransaction') return c.fetch(url, init);
    if (!url.includes('mainnet-beta')) return answer(b, { result: null });
    const sig = b.params[0];
    tries[sig] = (tries[sig] || 0) + 1;
    return sig === 'good-create' && tries[sig] < answersAt ? new Response('{}', { status: 503 }) : c.fetch(url, init);
  });
  try {
    return { tries, r: await firstBlock(good.mint, { background: false, retryMs: 1 }) };
  } finally {
    resetRpcPreference();
    setFetch(globalThis.createMockFetch());
  }
}

test('the one node that keeps the launch is waited for when it is busy', async () => {
  const { r } = await readPublic(3);
  assert.ok(Math.abs(r.bundlePct - 2.5) < 1e-9, JSON.stringify(r));
});

test('a launch that cannot be read says why, asks for nothing more, and is tried again soon', async () => {
  const { r, tries } = await readPublic(Infinity);
  assert.equal(r.why, 'launch not read: 503');
  assert.deepEqual(Object.keys(tries), ['good-create']);
  let t = Date.now();
  let reads = 0;
  const book = createBundleBook({ now: () => t, read: async (m) => { reads += 1; return m === 'busy' ? r : { error: 'x', why: 'not the launch' }; }, held: async () => 1, log: { log() {}, warn() {} } });
  await book.fill(['busy', 'cut']);
  t += BUNDLE.soonMs;
  await book.fill(['busy', 'cut']);
  assert.equal(reads, 3, 'only the busy one');
});

test('the scan tells the book when each coin launched, by the earliest source', async () => {
  const now = Date.now();
  assert.equal(launchedAt({ pair: { pairCreatedAt: now - HOUR }, jup: { firstPool: { createdAt: new Date(now - 9 * HOUR).toISOString() } } }, now), now - 9 * HOUR);
  assert.ok(Number.isNaN(launchedAt({ pair: { pairCreatedAt: now + HOUR } }, now)), 'a time still to come is no launch');
  const seen = [];
  const bundles = { fill: async (mints, { born }) => { seen.push(...mints.map((m) => [m, born(m)])); return new Map(); }, recent: () => ({}), facts: () => null, save() {} };
  const hunter = createHunter({ bundles, feeds: [] });
  await hunter.scanHooks().enrich([{ mint: 'M1', pair: { pairCreatedAt: now - HOUR } }]);
  assert.deepEqual(seen, [['M1', now - HOUR]]);
});

test('a missing field is named without the unit of its label', () => {
  assert.equal(fieldName('المحافظ المجمّعة (Bundles) %'), 'المحافظ المجمّعة (Bundles)');
  assert.equal(fieldName('السيولة $'), 'السيولة');
  assert.equal(fieldName('عدد الحاملين'), 'عدد الحاملين');
});
