// Data quality: how old, how trusted and how complete a decision's data is,
// what the HTTP layer does when a source fails, and how the readings of several
// sources become one fact.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './mock-api.js';
import { setFetch, relaxLimits, fetchJSON, cached, clearCache, cacheSize, health, pausedUntil, stamped, Limiter } from '../docs/js/data/http.js';
import { freshness, reliability, resolve, fact, confidenceOf, confidenceCap, confidenceLevel, sourceReport, sourceTrust, SHELF, SOURCES } from '../docs/js/engines/quality.js';
import { buildFacts, lpLock, createMemory, val, memeConfidence } from '../docs/js/engines/facts.js';
import { mintAccounts, parseMint, pairsFor, jupTokens, poolStats } from '../docs/js/data/solana.js';

relaxLimits();
const NOW = 1_800_000_000_000;
const MIN = 60_000;
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);
const reply = (status, data, headers = {}) => new Response(typeof data === 'string' ? data : JSON.stringify(data), { status, headers });

// --- age and trust ----------------------------------------------------------------

test('a reading is worth less as it ages, and some facts never age', () => {
  assert.equal(freshness(NOW - MIN, NOW, 'live'), 1);
  const half = NOW - (SHELF.live.fresh + SHELF.live.dead) / 2;
  near(freshness(half, NOW, 'live'), 0.5);
  assert.equal(freshness(NOW - 31 * MIN, NOW, 'live'), 0);
  assert.equal(freshness(NOW - 31 * MIN, NOW, 'slow') > 0.9, true, 'holders move slower than prices');
  assert.equal(freshness(NOW - 400 * DAY, NOW, 'fixed'), 1, 'who bought in the first block does not change');
  assert.equal(freshness(undefined, NOW, 'live'), 0, 'no time, no value');
  assert.equal(freshness(NOW + MIN, NOW, 'live'), 1, 'a clock slightly ahead is not punished');
});

test('a source that keeps failing loses trust, but never all of it', () => {
  assert.equal(reliability(null), 1);
  assert.equal(reliability({ ok: 50, fail: 0 }), 1);
  near(reliability({ ok: 5, fail: 10 }), 0.5);
  assert.equal(reliability({ ok: 0, fail: 500 }), 0.3);
  assert.ok(sourceTrust('chain') > sourceTrust('rugcheck') && sourceTrust('rugcheck') > sourceTrust('trench'));
  near(sourceTrust('rugcheck', { rugcheck: { ok: 5, fail: 10 } }), SOURCES.rugcheck.trust * 0.5);
});

test('two sources that agree give the trusted reading, two that disagree give the worse one', () => {
  const o = { now: NOW };
  const agree = resolve([fact(20, 'rugcheck', NOW), fact(21, 'jupiter', NOW)], { ...o, abs: 2, worse: 'high' });
  assert.equal(agree.v, 21, 'the more trusted source stands');
  assert.equal(agree.conflict, null);
  const dispute = resolve([fact(20, 'jupiter', NOW), fact(45, 'rugcheck', NOW)], { ...o, abs: 5, worse: 'high' });
  assert.equal(dispute.v, 45);
  assert.equal(dispute.src, 'rugcheck');
  assert.deepEqual(dispute.conflict.map((c) => c.v), [45, 20]);
  assert.ok(dispute.w < SOURCES.rugcheck.trust, 'a disputed fact counts for less');
  const bool = resolve([fact(true, 'jupiter', NOW), fact(false, 'chain', NOW)], { ...o, worse: 'low' });
  assert.equal(bool.v, false, 'one source saying the authority is still there is enough');
  // A reading worth less than half the best one cannot dispute it.
  const old = resolve([fact(10, 'dexscreener', NOW), fact(90, 'jupiter', NOW - 25 * MIN)], { ...o, abs: 5, worse: 'high' });
  assert.equal(old.v, 10);
  assert.equal(old.conflict, null);
  assert.equal(resolve([fact(NaN, 'jupiter', NOW), fact(null, 'chain', NOW), null], o), null, 'nothing known stays unknown');
});

test('confidence falls with what is missing, old or disputed', () => {
  const f = (key, x, weight = 10) => ({ key, ar: key, weight, fact: x });
  const good = (src = 'dexscreener') => resolve([fact(1, src, NOW)], { now: NOW });
  const full = confidenceOf([f('a', good()), f('b', good()), f('c', good())], { now: NOW });
  assert.equal(full.pct, 99);
  assert.equal(full.level, 'high');
  const hole = confidenceOf([f('a', good()), f('b', null), f('c', good())], { now: NOW });
  assert.equal(hole.pct, 66);
  assert.deepEqual(hole.missing.map((x) => x.key), ['b']);
  const stale = confidenceOf([f('a', good()), f('b', resolve([fact(1, 'dexscreener', NOW - 28 * MIN)], { now: NOW }))], { now: NOW });
  assert.deepEqual(stale.stale.map((x) => x.key), ['b']);
  assert.ok(stale.pct < 60);
  const split = confidenceOf([f('a', resolve([fact(1, 'chain', NOW), fact(9, 'jupiter', NOW)], { now: NOW, abs: 1, worse: 'high' }))], { now: NOW });
  assert.equal(split.conflicts.length, 1);
  assert.equal(confidenceOf([], { now: NOW }).pct, 0);
  assert.deepEqual(full.sources.map((s) => [s.id, s.n]), [['dexscreener', 3]]);
});

test('low confidence puts a ceiling on the score, lower the less is known', () => {
  let last = 101;
  for (const pct of [95, 70, 64, 56, 54, 41, 39, 0]) {
    const c = confidenceCap(pct);
    assert.ok(c <= last, `${pct} → ${c}`);
    last = c;
  }
  assert.ok(confidenceCap(54) < 55, 'half blind is never a strong trade');
  assert.equal(confidenceCap(80), 100);
  assert.equal(confidenceLevel(80), 'high');
  assert.equal(confidenceLevel(60), 'medium');
  assert.equal(confidenceLevel(10), 'low');
});

test('the sources report says which work, which struggle and which are down', () => {
  const r = sourceReport({
    dexscreener: { ok: 40, fail: 0, lastOk: NOW - MIN },
    rugcheck: { ok: 3, fail: 9, lastOk: NOW - HOUR, lastErrorAt: NOW - MIN, lastError: 'HTTP 503' },
    trench: { ok: 0, fail: 4, lastOk: null, lastErrorAt: NOW, lastError: 'timeout' },
  }, NOW);
  const by = Object.fromEntries(r.map((x) => [x.id, x]));
  assert.equal(by.dexscreener.state, 'ok');
  assert.equal(by.rugcheck.state, 'shaky');
  assert.equal(by.rugcheck.error, 'HTTP 503');
  assert.equal(by.trench.state, 'down');
  assert.equal(by.jupiter.state, 'idle');
  assert.ok(!r.some((x) => x.id === 'manual'), 'only sources that are asked');
});

// --- the HTTP layer when a source fails ----------------------------------------------

test('a failed refresh falls back to the last good answer while it is young enough', async () => {
  clearCache();
  let up = true;
  let n = 0;
  const read = () => cached('k', 0, async () => { n += 1; if (!up) throw new Error('down'); return { n }; }, { keepMs: 60 });
  assert.deepEqual(await read(), { n: 1 });
  up = false;
  assert.deepEqual(await read(), { n: 1 }, 'the earlier answer');
  await new Promise((r) => setTimeout(r, 90));
  await assert.rejects(read(), /down/, 'too old to stand in');
  await assert.rejects(cached('plain', 0, async () => { throw new Error('no fallback asked for'); }));
});

test('a source that fails four times in a row rests, and a coin it does not know is no failure', async () => {
  clearCache();
  const opts = { source: 'rugcheck', retries: 0 };
  let status = 404;
  let calls = 0;
  setFetch(async () => { calls += 1; return reply(status, {}); });
  const before = health.rugcheck?.fail || 0;
  for (let k = 0; k < 6; k++) await assert.rejects(fetchJSON('https://api.rugcheck.xyz/x', opts), (e) => e.status === 404);
  assert.equal(health.rugcheck.fail, before, 'not found is an answer');
  assert.equal(pausedUntil('rugcheck'), 0);
  status = 503;
  calls = 0;
  for (let k = 0; k < 4; k++) await assert.rejects(fetchJSON('https://api.rugcheck.xyz/x', opts), (e) => e.status === 503);
  assert.ok(pausedUntil('rugcheck') > Date.now());
  await assert.rejects(fetchJSON('https://api.rugcheck.xyz/x', opts), (e) => e.paused === true);
  assert.equal(calls, 4, 'a resting source is not asked');
  status = 200;
  await assert.doesNotReject(fetchJSON('https://api.hyperliquid.xyz/x', { source: 'hyperliquid', retries: 0 }), 'other sources go on');
  clearCache();
  assert.equal(pausedUntil('rugcheck'), 0);
  setFetch(globalThis.createMockFetch());
});

test('the cache drops expired answers instead of growing for weeks', async () => {
  clearCache();
  for (let k = 0; k < 900; k++) await cached(`x${k}`, 0, async () => k);
  assert.ok(cacheSize() <= 402, `${cacheSize()} entries`);
  clearCache();
});

test('an answer carries the time it was read', () => {
  const list = stamped([{ a: 1 }, { a: 2 }], NOW);
  assert.ok(list.every((x) => x.fetchedAt === NOW));
  assert.equal(stamped(null, NOW), null);
});

test('a limiter spends its burst at once and then keeps to its rate', async () => {
  const l = new Limiter({ perMinute: 600, burst: 3 });
  const t0 = Date.now();
  for (let k = 0; k < 3; k++) await l.take();
  assert.ok(Date.now() - t0 < 60, 'the burst is immediate');
  await l.take();
  assert.ok(Date.now() - t0 >= 80, 'the fourth waits for its token');
});

test('one failing chunk of prices does not lose the others', async () => {
  clearCache();
  const mk = (k) => `${String(k).padStart(2, '2').replace(/0/g, 'z')}${'A'.repeat(42)}`.slice(0, 44);
  const mints = Array.from({ length: 40 }, (_, k) => mk(k + 11));
  let fail = 'second';
  setFetch(async (url) => {
    const want = new URL(url).pathname.split('/').pop().split(',');
    if ((fail === 'second' && want.length === 10) || fail === 'all') return reply(500, {});
    return reply(200, want.map((m) => ({ chainId: 'solana', baseToken: { address: m }, priceUsd: '1', volume: { h24: 1 }, liquidity: { usd: 1 } })));
  });
  try {
    const got = await pairsFor(mints);
    assert.equal(got.size, 30);
    assert.ok([...got.values()].every((p) => p.fetchedAt > 0));
    clearCache();
    fail = 'all';
    await assert.rejects(pairsFor(mints), /500/, 'nothing read: the caller must know');
    clearCache();
    const kept = await pairsFor(mints, { keepMs: 10 * MIN });
    assert.equal(kept.size, 30, 'a ranking may use the last pairs');
  } finally {
    clearCache();
    setFetch(globalThis.createMockFetch());
  }
});

test('Jupiter is asked at its other host when the first refuses', async () => {
  clearCache();
  const hosts = [];
  setFetch(async (url) => {
    const u = new URL(url);
    hosts.push(u.hostname);
    return u.hostname === 'lite-api.jup.ag' ? reply(410, {}) : reply(200, [{ id: 'A', organicScore: 1 }]);
  });
  try {
    assert.equal((await jupTokens(['A'])).get('A').organicScore, 1);
    assert.deepEqual(hosts, ['lite-api.jup.ag', 'api.jup.ag']);
    clearCache();
    await jupTokens(['A']);
    assert.equal(hosts[2], 'api.jup.ag', 'the host that answered goes first');
  } finally {
    clearCache();
    setFetch(async (url) => (new URL(url).hostname === 'lite-api.jup.ag' ? reply(200, []) : reply(500, {})));
    await jupTokens(['B']);
    clearCache();
    setFetch(globalThis.createMockFetch());
  }
});

// --- facts ------------------------------------------------------------------------------

const PAIR = {
  dexId: 'raydium', pairAddress: 'P', fetchedAt: NOW, priceUsd: '0.001', priceNative: '0.000005', marketCap: 1e6, pairCreatedAt: NOW - 5 * DAY,
  liquidity: { usd: 100_000, base: 5e7, quote: 250 }, txns: { h1: { buys: 300, sells: 200 } }, volume: { m5: 5000, h1: 40_000, h6: 200_000, h24: 700_000 }, priceChange: { h1: 4 },
};

test('real liquidity is the SOL side of the pool, not the stated figure', () => {
  const F = buildFacts({ pair: PAIR, now: NOW });
  near(val(F, 'exitLiq'), 250 * 200, 1e-6); // 250 SOL at 200 dollars
  assert.equal(F.exitLiq.assumed, undefined);
  const thin = buildFacts({ pair: { ...PAIR, liquidity: { usd: 100_000, base: 5e8, quote: 40 } }, now: NOW });
  near(val(thin, 'exitLiq'), 8000, 1e-6);
  const blind = buildFacts({ pair: { ...PAIR, liquidity: { usd: 100_000 } }, now: NOW });
  assert.equal(val(blind, 'exitLiq'), 50_000);
  assert.equal(blind.exitLiq.assumed, true, 'half of the stated figure, and said to be assumed');
  const curve = buildFacts({ pair: { ...PAIR, dexId: 'pumpfun', liquidity: undefined }, now: NOW });
  assert.equal(curve.curve, true);
  assert.equal(val(curve, 'exitLiq'), undefined);
  const other = buildFacts({ pair: PAIR, gecko: { address: 'P', reserve_in_usd: '30000', fetchedAt: NOW }, now: NOW });
  assert.equal(val(other, 'liq'), 30_000, 'the lower reading of the same pool');
  assert.equal(other.liq.conflict.length, 2);
});

test('the lock is read with its first large unlock, and a nonsense date is unknown', () => {
  assert.equal(lpLock(null, NOW), null);
  assert.equal(lpLock({ markets: [] }, NOW), null);
  assert.deepEqual(lpLock({ lpLockedPct: 100 }, NOW), { pct: 100, until: null, days: null });
  const s = (d) => Math.round((NOW + d * DAY) / 1000);
  const l = lpLock({ lpLockedPct: 95, lockers: { a: { unlockDate: s(2), usdcLocked: 10 }, b: { unlockDate: s(40), usdcLocked: 900 }, c: { unlockDate: s(400), usdcLocked: 100 } } }, NOW);
  near(l.days, 40, 0.01); // the 2-day lock is 1% of the value
  near(lpLock({ lpLockedPct: 95, lockers: { a: { unlockDate: (NOW + 3 * DAY), usdcLocked: 0 } } }, NOW).days, 3, 0.01);
  assert.equal(lpLock({ lpLockedPct: 95, lockers: { a: { unlockDate: 0 }, b: { unlockDate: 'soon' } } }, NOW).until, null);
  assert.equal(lpLock({ markets: [{ lp: { lpLockedPct: 40 } }, { lp: { lpLockedPct: 88 } }] }, NOW).pct, 88);
});

test('different buyers, organic volume and holder growth come from the sources that count them', () => {
  const F = buildFacts({
    pair: PAIR,
    gecko: { address: 'P', fetchedAt: NOW, transactions: { h1: { buys: 300, sells: 200, buyers: 210, sellers: 90 } } },
    jup: { id: 'M', fetchedAt: NOW, holderCount: 2200, organicScoreLabel: 'High', audit: { isSus: false, devBalancePercentage: 1.5 }, stats1h: { buyVolume: 6000, sellVolume: 4000, buyOrganicVolume: 3000, sellOrganicVolume: 1000, holderChange: 6, liquidityChange: -14 } },
    now: NOW,
  });
  near(val(F, 'uniqueBuys'), 0.7);
  near(val(F, 'buyerShare'), 0.7);
  near(val(F, 'organic'), 0.4);
  assert.equal(val(F, 'holderChg'), 6);
  assert.equal(val(F, 'liqChg'), -14);
  assert.equal(val(F, 'organicLabel'), 'high');
  assert.equal(val(F, 'devPct'), 1.5);
  const few = buildFacts({ pair: PAIR, gecko: { address: 'P', transactions: { h1: { buys: 4, sells: 2, buyers: 1, sellers: 1 } } }, jup: { id: 'M', stats1h: { buyVolume: 100, sellVolume: 50, buyOrganicVolume: 1 } }, now: NOW });
  assert.equal(val(few, 'uniqueBuys'), undefined, 'a handful of trades says nothing');
  assert.equal(val(few, 'organic'), undefined);
});

test('the chain has the last word on authorities, and linked wallets are only ever a warning', () => {
  const rug = { fetchedAt: NOW, mintAuthority: null, freezeAuthority: null, token: { supply: 1e15 }, topHolders: [] };
  const ok = buildFacts({ pair: PAIR, rug, mintAcc: { mintRevoked: true, freezeRevoked: true, fetchedAt: NOW }, now: NOW });
  assert.equal(ok.mintRevoked.src, 'chain');
  assert.equal(ok.mintRevoked.shelf, 'fixed', 'a revoked authority never comes back');
  const bad = buildFacts({ pair: PAIR, rug, mintAcc: { mintRevoked: false, freezeRevoked: true, fetchedAt: NOW }, now: NOW });
  assert.equal(val(bad, 'mintRevoked'), false);
  assert.ok(bad.mintRevoked.conflict);
  const nets = (tokenAmount) => buildFacts({ pair: PAIR, rug: { ...rug, insiderNetworks: [{ id: 'x', size: 30, tokenAmount }] }, now: NOW });
  assert.equal(val(nets(8e13), 'cluster'), 8);
  assert.equal(val(nets(1e9), 'cluster'), undefined, 'a share too small to matter is not called clean');
  assert.equal(val(nets(9e15), 'cluster'), undefined, 'more than the supply is a misreading');
});

test('missing data stays missing and lowers the confidence', () => {
  const bare = buildFacts({ pair: PAIR, now: NOW });
  for (const k of ['top10', 'mintRevoked', 'lpPct', 'bundled', 'devPct', 'devSold', 'buyers']) assert.equal(val(bare, k), undefined, k);
  const c = memeConfidence(bare, { now: NOW });
  assert.ok(c.pct < 40, `${c.pct}`);
  assert.ok(c.missing.some((x) => x.key === 'bundled'));
  const none = buildFacts({ now: NOW });
  assert.equal(memeConfidence(none, { now: NOW }).pct, 0);
});

test('two readings of a coin show its liquidity move, and the memory stays small', () => {
  const m = createMemory({ keep: 3 });
  m.note('A', NOW - 30 * MIN, { liq: 100_000 });
  m.note('A', NOW - 2 * MIN, { liq: 70_000 });
  const past = m.past('A', NOW);
  assert.equal(past.liq, 100_000);
  const F = buildFacts({ pair: { ...PAIR, liquidity: { usd: 60_000 } }, past, now: NOW });
  near(val(F, 'liqChg'), -40);
  assert.equal(m.past('A', NOW + 3 * HOUR), null, 'too long ago to compare');
  for (const k of 'BCDE') m.note(k, NOW, { liq: 1 });
  assert.equal(m.size(), 3);
});

test('mint accounts are read from the chain in one call; what cannot be read stays unknown', async () => {
  clearCache();
  assert.equal(parseMint('M', null), null);
  assert.equal(parseMint('M', { data: { parsed: { type: 'account', info: {} } } }), null);
  assert.deepEqual(parseMint('M', { owner: 'T', data: { parsed: { type: 'mint', info: { mintAuthority: null, freezeAuthority: 'X' } } } }), { mint: 'M', program: 'T', mintRevoked: true, freezeRevoked: false });
  const M = globalThis.MOCK_MINTS;
  const got = await mintAccounts([M.pass, M.rug]);
  assert.equal(got.get(M.pass).mintRevoked, true);
  assert.equal(got.get(M.rug).mintRevoked, false);
  const pools = await poolStats(['not an address']);
  assert.equal(pools.size, 0);
});
