// Launch radar: the stream parser, curve progress, the score and its flags, the
// on-chain check, the plan, and the live radar on the offline mocks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './mock-api.js';
import { setFetch, relaxLimits } from '../docs/js/data/http.js';
import { setSocketFactory } from '../docs/js/data/pumpportal.js';
import * as R from '../docs/js/engines/radar.js';
import { launchForensics, walletBuys } from '../docs/js/data/chain.js';
import { createRadar } from '../docs/js/engines/radarLive.js';

relaxLimits();
setFetch(globalThis.createMockFetch());
const L = globalThis.MOCK_LAUNCHES;
const byKey = Object.fromEntries(L.map((x) => [x.key, x]));
const NOW = 1_800_000_000_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function created(over = {}) {
  const ev = R.parsePumpMessage(JSON.stringify({
    signature: 's', mint: byKey.good.mint, traderPublicKey: byKey.good.dev, txType: 'create', initialBuy: 30e6, solAmount: 0.86,
    bondingCurveKey: byKey.good.curve, vTokensInBondingCurve: 1_043_000_000, vSolInBondingCurve: 30.86, marketCapSol: 29.6,
    name: 'Good Cat', symbol: 'GCAT', uri: 'https://ipfs.mock/ipfs/good', pool: 'pump', ...over,
  }), NOW);
  assert.equal(ev.kind, 'create');
  return Object.assign(ev.launch, { creatorCount: 1, cloneCount: 0 });
}

test('stream messages are read loosely and anything odd is ignored', () => {
  const l = created();
  assert.equal(l.symbol, 'GCAT');
  assert.equal(l.creator, byKey.good.dev);
  assert.equal(l.createdAt, NOW);
  assert.equal(R.parsePumpMessage('{"message":"Successfully subscribed"}').kind, 'ack');
  assert.equal(R.parsePumpMessage('not json').kind, 'unknown');
  assert.equal(R.parsePumpMessage('[1,2]').kind, 'unknown');
  assert.equal(R.parsePumpMessage(JSON.stringify({ mint: '<script>', txType: 'create' })).kind, 'unknown', 'a mint must be an address');
  const mig = R.parsePumpMessage(JSON.stringify({ mint: byKey.good.mint, txType: 'migrate', pool: 'pump-amm' }), NOW);
  assert.equal(mig.kind, 'migrate');
  assert.equal(R.parsePumpMessage(JSON.stringify({ mint: byKey.good.mint, pool: 'raydium' })).kind, 'migrate', 'no txType but a pool');
  assert.equal(R.parsePumpMessage(JSON.stringify({ mint: byKey.good.mint, txType: 'buy', solAmount: 1 })).kind, 'trade');
  const long = R.parsePumpMessage(JSON.stringify({ mint: byKey.good.mint, txType: 'create', name: 'x'.repeat(500), uri: 'u' }));
  assert.equal(long.launch.name.length, 60, 'names are cut');
});

test('curve progress agrees whether it comes from tokens left or from market cap', () => {
  assert.ok(Math.abs(R.PUMP.startMcapSol - 27.96) < 0.05);
  assert.ok(Math.abs(R.PUMP.gradMcapSol - 410.9) < 1);
  const l = created();
  const byTokens = R.bondingProgress(l);
  assert.ok(Math.abs(byTokens - 30 / 793.1) < 1e-3);
  const byMcap = R.bondingProgress({ ...l, vTokens: NaN });
  assert.ok(Math.abs(byMcap - byTokens) < 0.01, `${byMcap} vs ${byTokens}`);
  assert.equal(R.bondingProgress({ ...l, migrated: true }), 1);
  assert.ok(Number.isNaN(R.bondingProgress({ ...l, pool: 'bonk' })), 'another launchpad: unknown');
  const market = { mcapUsd: 40000, solUsd: 200 };
  assert.ok(R.bondingProgress({ ...l, market }) > 0.8);
  assert.equal(R.stageOf({ ...l, market }, NOW), 'running');
  assert.equal(R.stageOf(l, NOW + 60_000), 'fresh');
  assert.equal(R.stageOf(l, NOW + 25 * 60_000), 'stalled');
  assert.equal(R.stageOf({ ...l, market: { mcapUsd: 80000, solUsd: 200 } }, NOW), 'graduating');
});

test('creator history finds serial launchers and clones within 24 hours', () => {
  const h = R.loadHistory(null);
  const a = { creator: 'C1', symbol: 'PEPE', name: 'Pepe Moon' };
  assert.deepEqual(R.noteLaunch(h, a, NOW), { creatorCount: 1, cloneCount: 0 });
  assert.deepEqual(R.noteLaunch(h, { creator: 'C1', symbol: 'DOGE', name: 'Doge' }, NOW + 1), { creatorCount: 2, cloneCount: 0 });
  assert.deepEqual(R.noteLaunch(h, { creator: 'C2', symbol: 'pepe', name: 'Other' }, NOW + 2), { creatorCount: 1, cloneCount: 1 });
  assert.equal(R.noteLaunch(h, { creator: 'C1', symbol: 'X1', name: 'Y1' }, NOW + R.HISTORY_MS + 10).creatorCount, 1, 'a day later the count starts again');
  const pruned = R.pruneHistory(h, NOW + R.HISTORY_MS + 10);
  assert.deepEqual(Object.keys(pruned.creators), ['C1']);
  assert.deepEqual(R.loadHistory({ creators: { a: [1, 'x'] }, names: 'bad' }), { creators: { a: [1] }, names: {} });
});

test('keywords match whole words, tickers or long fragments', () => {
  const l = { name: 'Trump Daily', symbol: 'TDAILY', meta: { description: 'An AI agent for cats' } };
  assert.equal(R.matchKeyword(l, ['trump']), 'trump');
  assert.equal(R.matchKeyword(l, ['ai agent']), 'ai agent');
  assert.equal(R.matchKeyword(l, ['ai']), 'ai', 'whole word');
  assert.equal(R.matchKeyword({ name: 'Daisy', symbol: 'DSY' }, ['ai']), null, 'not inside another word');
  assert.equal(R.matchKeyword({ name: 'x', symbol: 'MOCKCAT' }, ['mockcat']), 'mockcat');
  assert.equal(R.matchKeyword(l, ['']), null);
});

test('links are kept only as https, and handles become links', () => {
  assert.equal(R.safeUrl('javascript:alert(1)'), '');
  assert.equal(R.safeUrl('https://x.com/a'), 'https://x.com/a');
  const m = R.cleanMeta({ twitter: '@goodcat', telegram: 'goodchat', website: 'goodcat.io', image: 'data:x', description: 7 });
  assert.equal(m.twitter, 'https://x.com/goodcat');
  assert.equal(m.telegram, 'https://t.me/goodchat');
  assert.equal(m.website, 'https://goodcat.io');
  assert.equal(m.image, '');
  assert.equal(m.description, '');
  assert.equal(R.metaUrl('ipfs://Qm123'), 'https://ipfs.io/ipfs/Qm123');
  assert.equal(R.metaUrl('http://evil'), '');
});

test('the score rewards a clean launch and flags the dangerous ones', () => {
  const good = created();
  good.meta = R.cleanMeta(byKey.good.meta);
  good.metaStatus = 'ok';
  const g = R.scoreLaunch(good, { now: NOW + 30_000 });
  assert.equal(g.verdict, 'promising', JSON.stringify(g));
  assert.ok(g.flags.some((f) => f.text.includes('تويتر')));

  const big = created({ initialBuy: 250e6 });
  assert.equal(R.scoreLaunch(big, { now: NOW }).verdict, 'danger');
  const serial = Object.assign(created(), { creatorCount: 3 });
  assert.ok(R.scoreLaunch(serial, { now: NOW }).flags.some((f) => f.level === 'danger' && f.text.includes('متسلسل')));
  const clone = Object.assign(created(), { cloneCount: 2 });
  assert.ok(R.scoreLaunch(clone, { now: NOW }).flags.some((f) => f.text.includes('نسخة')));
  const tweet = created();
  tweet.meta = R.cleanMeta({ twitter: 'https://x.com/elonmusk/status/123' });
  tweet.metaStatus = 'ok';
  assert.ok(R.scoreLaunch(tweet, { now: NOW }).flags.some((f) => f.text.includes('تغريدة')));

  const sold = created();
  sold.forensics = { bundlePct: 1, sniperPct: 2, top10Pct: 10, devSold: true, partial: false };
  const s = R.scoreLaunch(sold, { now: NOW });
  assert.equal(s.verdict, 'danger');
  assert.equal(s.flags[0].level, 'danger', 'dangers first');
  assert.equal(s.flags[0].rule.n, R.RULES.devSellOrder.n);
  const bundled = created();
  bundled.forensics = { bundlePct: 14, bundlers: 2, sniperPct: 20, top10Pct: 35, devSold: false, partial: true };
  const b = R.scoreLaunch(bundled, { now: NOW });
  assert.ok(b.flags.some((f) => f.text.includes('على الأقل 14.0%')));
  assert.ok(b.flags.some((f) => f.text.includes('القنّاصون')));
  assert.ok(b.flags.some((f) => f.text.includes('أعلى 10')));
  assert.ok(b.score >= 0 && b.score <= 100);
});

test('the on-chain check separates the developer, bundlers and snipers', () => {
  const mint = byKey.good.mint;
  const dev = 'DEV';
  const curve = 'CURVE';
  const bal = (owner, a) => ({ mint, owner, uiTokenAmount: { uiAmount: a, decimals: 6, amount: String(a * 1e6) } });
  const tx = (payer, owner, amount) => ({ transaction: { message: { accountKeys: [payer] } }, meta: { preTokenBalances: [bal(curve, 5e8)], postTokenBalances: [bal(curve, 5e8 - amount), bal(owner, amount)] } });
  const sigs = [
    { signature: 'late', slot: 120 }, { signature: 's1', slot: 103 }, { signature: 'fail', slot: 101, err: { x: 1 } },
    { signature: 'b2', slot: 100 }, { signature: 'b1', slot: 100 }, { signature: 'c', slot: 100 },
  ];
  const txs = { c: tx(dev, dev, 40e6), b1: tx('A', 'A', 60e6), b2: tx('B', 'B', 50e6), s1: tx('S', 'S', 30e6) };
  const largest = [{ address: 'ac', amount: 700e6 }, { address: 'ad', amount: 40e6 }, { address: 'aa', amount: 60e6 }];
  const r = R.forensicsFromChain({ sigs, txs, mint, curve, largest, owners: { ac: curve, ad: dev, aa: 'A' }, devBalance: 10e6 });
  assert.equal(r.dev, dev, 'the creation fee payer is the developer');
  assert.equal(r.bundleTx, 3);
  assert.equal(r.sniperTx, 1);
  assert.equal(r.bundlers, 2);
  assert.ok(Math.abs(r.bundlePct - 11) < 1e-9);
  assert.ok(Math.abs(r.sniperPct - 3) < 1e-9);
  assert.ok(Math.abs(r.devBoughtPct - 4) < 1e-9);
  assert.equal(r.devSold, true, 'holds a quarter of what it bought');
  assert.ok(Math.abs(r.top10Pct - 10) < 1e-9, 'the curve is left out');
  assert.equal(r.excludedPool, true);
  const partial = R.forensicsFromChain({ sigs, txs: { c: txs.c }, mint, curve });
  assert.equal(partial.partial, true);
  assert.equal(partial.devSold, null, 'balance unknown');
  assert.deepEqual(R.forensicsFromChain({ sigs: [] }), { error: 'no-history' });
});

test('the on-chain check runs against the RPC and finds the bundle', async () => {
  const good = await launchForensics(byKey.good.mint, { dev: byKey.good.dev, curve: byKey.good.curve, devBuyTokens: byKey.good.devBuy });
  assert.ok(Math.abs(good.bundlePct - 2.5) < 1e-9, JSON.stringify(good));
  assert.ok(Math.abs(good.sniperPct - 2) < 1e-9);
  assert.equal(good.devSold, false);
  assert.equal(good.partial, false);
  assert.ok(good.top10Pct < 30);
  const ser = await launchForensics(byKey.ser1.mint, { curve: byKey.ser1.curve });
  assert.equal(ser.dev, byKey.ser1.dev, 'developer found from the creation transaction');
  assert.ok(ser.bundlePct >= 10);
  const kw = await launchForensics(byKey.kw.mint, { dev: byKey.kw.dev, curve: byKey.kw.curve });
  assert.equal(kw.devSold, true);
  await assert.rejects(launchForensics('nope'), /غير صالح/);
});

test('a followed wallet: the first look only records, later buys are reported', async () => {
  const w = globalThis.MOCK_WALLET;
  const first = await walletBuys(w, { init: true });
  assert.deepEqual(first.buys, []);
  const next = await walletBuys(w, { since: first.latest });
  assert.equal(next.buys.length, 1, 'wrapped SOL is not a buy');
  assert.equal(next.buys[0].mint, byKey.good.mint);
});

test('the plan scales the size and cites the rules', () => {
  const l = created();
  const p = R.launchPlan(l, { accountUsd: 1000, memeAllocPct: 15, memePerTradePct: 10, launchSizePct: 50 }, NOW, 0.00004);
  assert.equal(p.perTrade, 15);
  assert.equal(p.size, 7.5);
  assert.equal(p.exits[0].mult, 2);
  assert.equal(p.exits[0].rule.n, 4);
  assert.ok(p.stops.some((s) => s.text.includes('باع المطوّر')));
  assert.equal(p.levels.x2, 0.00008);
  assert.ok(Math.abs(p.levels.stop - 0.000028) < 1e-12);
  assert.equal(R.launchPlan({ ...l, migrated: true }, {}, NOW).entry[0].rule, R.RULES.migrationRetest);
  assert.equal(R.launchPlan(l, {}, NOW).levels, null);
  assert.equal(R.checklist(l).length, 8);
  assert.equal(R.checklist(l).find((c) => c.text.includes('5%')).ok, true);
});

test('news keeps Solana items once, newest first, with safe links', () => {
  const list = [];
  const items = [
    { chainId: 'solana', tokenAddress: byKey.good.mint, description: 'gm', links: [{ type: 'twitter', url: 'https://x.com/a' }, { type: 'x', url: 'javascript:1' }], icon: 'https://cdn/x.png' },
    { chainId: 'base', tokenAddress: '0xabc' },
  ];
  assert.equal(R.mergeNews(list, items, 'profile', 1).length, 1);
  assert.equal(R.mergeNews(list, items, 'profile', 2).length, 0, 'seen before');
  assert.deepEqual(list[0].links, [{ type: 'twitter', url: 'https://x.com/a' }]);
});

test('the live radar reads the stream, checks launches and alerts once', async () => {
  setSocketFactory((url) => new globalThis.MockWebSocket(url));
  const settings = { radarKeywords: ['mockcat'], trackedDevs: [byKey.bigdev.dev], trackedWallets: [], radarMinScore: 70, radarAlerts: true, accountUsd: 1000, memeAllocPct: 15, memePerTradePct: 10, launchSizePct: 50 };
  const got = [];
  let saved = null;
  let changes = 0;
  const radar = createRadar({ getSettings: () => settings, onAlert: (a) => got.push(a), onChange: () => { changes += 1; }, history: { load: () => null, save: (h) => { saved = h; } }, throttleMs: 5 });
  radar.start();
  try {
    await sleep(700);
    const st = radar.status();
    assert.equal(st.counts.create, L.length);
    assert.equal(st.counts.migrate, 1);
    assert.equal(st.state, 'open');
    assert.ok(radar.hourCount() >= L.length);
    assert.equal(radar.get(byKey.ser3.mint).creatorCount, 3, 'third launch by the same wallet');
    assert.equal(radar.get(byKey.ser3.mint).verdict, 'danger');
    assert.equal(radar.get(byKey.clone.mint).cloneCount, 1);
    assert.equal(radar.get(byKey.good.mint).metaStatus, 'ok');
    assert.equal(radar.get(byKey.good.mint).migrated, true);
    assert.ok(got.some((a) => a.kind === 'dev' && a.mint === byKey.bigdev.mint), 'followed developer launched');
    assert.ok(got.some((a) => a.kind === 'kw' && a.mint === byKey.kw.mint), 'keyword');
    // Promising launches are checked on chain before their alert.
    const good = radar.get(byKey.good.mint);
    assert.ok(good.forensics && !good.forensics.running, JSON.stringify(good.forensics));
    assert.ok(got.some((a) => a.kind === 'score' && a.mint === byKey.good.mint), JSON.stringify(got.map((a) => a.kind + a.mint)));
    const before = got.length;
    radar.refresh();
    await sleep(20);
    assert.equal(got.length, before, 'an alert fires once');
    await radar.pollMarket();
    assert.ok(radar.get(byKey.good.mint).market, 'DexScreener market read');
    assert.ok(radar.list('promising').length >= 1);
    assert.ok(radar.list('migrated').some((l) => l.mint === byKey.good.mint));
    assert.ok(radar.list('mine').length >= 2);
    assert.ok(radar.raw().length > 0);
    await radar.pollNews();
    assert.ok(radar.news().length >= 2);
    const opened = await radar.lookup(byKey.kw.mint);
    assert.equal(opened.opened, true);
    const kwCheck = await radar.inspect(byKey.kw.mint);
    assert.equal(kwCheck.devSold, true);
    assert.ok(got.some((a) => a.kind === 'devsold'), 'a seller is reported for a token the user opened');
    settings.trackedWallets = [globalThis.MOCK_WALLET];
    await radar.pollWallets();
    await radar.pollWallets();
    assert.ok(got.some((a) => a.kind.startsWith('w:')), 'followed wallet bought');
    assert.ok(changes > 0);
  } finally {
    radar.stop();
  }
  assert.ok(saved && Object.keys(saved.creators).length >= 3, 'creator history saved on stop');
  assert.equal(radar.status().state, 'idle');
});

test('a dropped stream reconnects with a growing wait', async () => {
  const sockets = [];
  setSocketFactory((url) => { const s = new globalThis.MockWebSocket(url); sockets.push(s); return s; });
  const states = [];
  const radar = createRadar({ getSettings: () => ({}), throttleMs: 1 });
  radar.start();
  try {
    await sleep(60);
    sockets[0].close();
    await sleep(20);
    const st = radar.status();
    assert.equal(st.state, 'waiting');
    assert.equal(st.wait, 2000);
    states.push(st.state);
  } finally {
    radar.stop();
  }
  assert.equal(sockets.length, 1, 'no second socket before the wait ends');
});
