// One coin, one score: what the phone takes from the server's snapshot, how it
// is checked, and that both sides judge the same trade the same way.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './mock-api.js';

const mem = new Map();
globalThis.localStorage ??= { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
globalThis.document ??= { visibilityState: 'visible', addEventListener() {}, getElementById() { return null; } };

const { setFetch, relaxLimits } = await import('../docs/js/data/http.js');
const { server, serverContext } = await import('../docs/js/data/server.js');
const { state, market, scoring, runMemes } = await import('../docs/js/state.js');
const { db } = await import('../docs/js/store.js');
const { phonePicks, bestPicks } = await import('../docs/js/phonePicks.js');
const { scanMemes, judgeRows } = await import('../docs/js/engines/memes.js');
const { marketRegime } = await import('../docs/js/engines/regime.js');
const { judgeLaunch } = await import('../docs/js/engines/judge.js');
const { createOutcomes, oddsOf, BANDS } = await import('../docs/js/engines/outcomes.js');
const { withManual, buildFacts, memeConfidence, val } = await import('../docs/js/engines/facts.js');
const { createRadar } = await import('../docs/js/engines/radarLive.js');
const { createHunter } = await import('../monitor/hunter.mjs');
const { TREND } = await import('../docs/js/engines/narratives.js');

relaxLimits();
setFetch(globalThis.createMockFetch());
const M = globalThis.MOCK_MINTS;
const LAUNCHES = globalThis.MOCK_LAUNCHES;
const MIN = 60_000;
const HOUR = 60 * MIN;
const perps = (sol, btc = sol) => ['SOL', 'BTC', 'ETH', 'XRP', 'DOGE'].map((coin) => ({ coin, trend: { high: coin === 'BTC' ? btc : sol, base: sol }, change24h: sol * 3 }));
const clean = () => { server.snap = null; state.perps = null; state.memes = null; state.fng = null; state.global = null; };

test('only fresh and well-formed readings leave the snapshot', () => {
  const now = 1_800_000_000_000;
  const good = {
    v: 1, at: now - MIN,
    market: { score: 40, level: 'off', ar: '<b>x</b>', at: now - 5 * MIN, parts: [{ key: 'sol', pts: 30, text: 'SOL صاعد' }, { key: 'bad', pts: 'x' }] },
    trends: { updatedAt: now - 10 * MIN, match: [['mock kitty', ['gtrends', 'nope'], now - HOUR], ['old', ['gnews'], now - TREND.freshMs - 1], [7, [], 1], 'junk'] },
    outcomes: { learn: { meme: { weights: { flow: 1.2, dev: 9, lp: 'x' } }, launch: {}, perp: null } },
    bundles: { [M.pass]: [6, 2.5, now - HOUR], [M.moon]: [250, 1, now], nope: [1, 1, now], [M.wash]: [4, null, now - HOUR], [M.rug]: 'x' },
  };
  const c = serverContext(good, now);
  assert.equal(c.regime.level, 'on', 'the level follows the score, not what the snapshot says');
  assert.equal(c.regime.ar, 'السوق مساعد');
  assert.equal(c.regime.parts.length, 1);
  assert.deepEqual(c.hot.map((h) => [h.term, h.key, h.sources, h.fresh]), [['mock kitty', 'mockkitty', ['gtrends'], true], ['old', 'old', ['gnews'], false]]);
  assert.deepEqual(c.weights, { meme: { flow: 1.2 }, launch: {}, perp: {} });
  assert.deepEqual([...c.bundles.keys()].sort(), [M.pass, M.wash].sort());
  assert.deepEqual({ ...c.bundles.get(M.pass), snipers: 0 }, { bundled: 2.5, bundleBought: 6, snipers: 0, at: now - HOUR });
  assert.equal(c.bundles.get(M.wash).bundled, 4, 'what is left is unknown: all of it counts');

  const later = serverContext(good, now + 3 * HOUR);
  assert.equal(later.regime, null, 'an old market is an unknown one');
  assert.equal(later.hot, null);
  assert.equal(later.weights.meme.flow, 1.2, 'weights stand longer');
  assert.equal(serverContext(good, now + 80 * HOUR).weights, null);

  for (const odd of [null, {}, { v: 1, market: 'x', trends: { match: 3 }, outcomes: 7, bundles: [1] }, { v: 1, market: { score: 1e9, at: now + HOUR } }]) {
    const e = serverContext(odd, now);
    assert.deepEqual([e.regime, e.hot, e.weights, e.bundles.size, e.oddsFor('meme', 60)], [null, null, null, 0, null]);
  }
});

test('the market around a trade is the newer of the two readings, or unknown', () => {
  const now = Date.now();
  clean();
  assert.equal(market(now), null);
  state.perps = { at: now - 10 * MIN, results: perps(1) };
  assert.equal(market(now).level, 'on');
  server.snap = { v: 1, at: now, market: { score: -60, at: now - 2 * MIN, parts: [] } };
  assert.equal(market(now).level, 'off', 'the server looked later');
  state.perps.at = now - MIN;
  assert.equal(market(now).level, 'on', 'this phone just looked');
  state.perps.at = now - 2 * HOUR;
  server.snap.market.at = now - 2 * HOUR;
  assert.equal(market(now), null, 'two old readings are none');
  clean();
});

test('the phone and the server give the same coin the same score', async () => {
  clean();
  const now = Date.now();
  const words = [{ term: 'gmpass', key: 'gmpass', heat: 9, sources: ['gtrends', 'gnews'], first: now - HOUR, fresh: true, crypto: false, sample: { title: 'x' } }];
  const regime = marketRegime({ perps: perps(-1), now, at: now });
  const weights = { meme: { flow: 1.4, holders: 0.7 }, launch: {}, perp: {} };
  const scan = await scanMemes();
  const theirs = structuredClone(scan.rows);
  judgeRows(theirs, { now, regime, hot: words, weights });
  // What the server serves, as it arrives: through JSON.
  server.snap = JSON.parse(JSON.stringify({
    v: 1, at: now,
    market: { score: regime.score, level: regime.level, ar: regime.ar, at: regime.at, parts: regime.parts.map((p) => ({ key: p.key, pts: Math.round(p.pts), text: p.text })) },
    trends: { updatedAt: now, match: words.map((h) => [h.term, h.sources, h.first]) },
    outcomes: { learn: { meme: { weights: weights.meme }, launch: { weights: {} }, perp: { weights: {} } } },
  }));
  state.memes = { at: now, rows: scan.rows };
  const mine = structuredClone(scan.rows);
  judgeRows(mine, scoring(now));
  const by = new Map(theirs.map((r) => [r.mint, r]));
  for (const r of mine) {
    const t = by.get(r.mint);
    assert.equal(r.judge.score, t.judge.score, r.symbol);
    assert.equal(r.judge.verdict.key, t.judge.verdict.key, r.symbol);
    assert.equal(r.judge.confidence.pct, t.judge.confidence.pct, r.symbol);
    assert.deepEqual(r.judge.parts.map((p) => [p.key, p.pts, p.label]), t.judge.parts.map((p) => [p.key, p.pts, p.label]), r.symbol);
  }
  const pass = mine.find((r) => r.mint === M.pass);
  assert.equal(pass.trend?.term, 'gmpass');
  assert.notEqual(pass.judge.score, structuredClone(scan.rows).map((r) => { judgeRows([r], { now }); return r; }).find((r) => r.mint === M.pass).judge.score, 'the context matters');
  clean();
});

test("the hunter's snapshot carries what the phone needs", async () => {
  const now = Date.now();
  const hunter = createHunter({ now: () => now, feeds: [], log: { info() {}, warn() {} } });
  const scan = await scanMemes();
  hunter.onScan({ memes: scan, regime: marketRegime({ perps: perps(1), now, at: now }) });
  const c = serverContext(JSON.parse(JSON.stringify(hunter.snapshot())), now);
  assert.equal(c.regime.level, 'on');
  assert.deepEqual(c.weights, { meme: {}, launch: {}, perp: {} });
  assert.equal(c.hot, null, 'no trends read yet');
});

test('a scan shows the coins as soon as they are judged, then where to enter, and asks the server for the bundles', async () => {
  clean();
  db.settings.serverUrl = '';
  const now = Date.now();
  server.snap = { v: 1, at: now, bundles: { [M.moon]: [1.5, 1, now - HOUR] } };
  const seen = [];
  const { subscribe } = await import('../docs/js/state.js');
  const off = subscribe((p) => { if (p.memes) seen.push(p.memes.rows.map((r) => r.plan?.stage)); });
  await runMemes();
  off();
  assert.equal(state.memesError, null);
  assert.equal(seen.length, 2, 'once judged, once charted');
  assert.ok(seen[0].every((s) => s === 'unknown' || s === 'avoid' || s === 'chasing'), `no zones before the charts: ${seen[0]}`);
  assert.ok(state.memes.charted >= 1);
  assert.ok(state.memes.rows.some((r) => ['zone', 'zoneQuiet', 'wait', 'deep'].includes(r.plan.stage)), 'the best ones have a zone');
  assert.ok(state.memes.rows.every((r) => r.judge && r.judge.verdict));
  const moon = state.memes.rows.find((r) => r.mint === M.moon);
  assert.equal(val(moon.facts, 'bundleBought'), 1.5, 'read by the server, used here');
  clean();
});

test("this phone's own picks are judged again as time passes: old data never keeps a high score", async () => {
  clean();
  db.settings.radarLive = false;
  const now = Date.now();
  await runMemes();
  state.memes.at = now;
  const fresh = phonePicks(now).list[0];
  const old = phonePicks(now + 3 * HOUR).list[0];
  assert.ok(fresh.confidence.pct > old.confidence.pct);
  assert.ok(old.confidence.stale.length > 0);
  assert.equal(fresh.verdict.key, 'enter');
  assert.equal(old.verdict.key, 'wait');
  assert.ok(old.score < 55);
  assert.match(old.verdict.why.join(' '), /آخر سعر عنا من 3 ساعات/);
  assert.equal(bestPicks(now).source, 'phone');
  db.settings.radarLive = true;
  clean();
});

test('a launch whose price went silent for five minutes is not called suitable', () => {
  const now = Date.now();
  const at = (ago) => judgeLaunch({ mint: 'x', createdAt: now - 20 * MIN, seen: 'created', flags: [], meta: {}, market: { priceUsd: 1, mcapUsd: 5e4, buysM5: 60, sellsM5: 20, volM5: 9000, buysH1: 1, sellsH1: 1, volH1: 1, at: now - ago } }, [{ key: 'radar', label: 'x', pts: 78 }], { now });
  assert.ok(!at(2 * MIN).limits.some((x) => x.key === 'stale'));
  const old = at(6 * MIN);
  assert.ok(old.limits.some((x) => x.key === 'stale' && x.cap === 54));
});

test('rows kept by an earlier version, without facts, still rank and never throw', () => {
  clean();
  const now = Date.now();
  state.memes = { at: now, rows: [{ mint: M.pass, symbol: 'OLD', score: 70, screen: { level: 'passed' }, plan: { stage: 'zone', stageText: 'بالمنطقة' }, liq: 50000, ageMin: 3000, facts: null }] };
  const p = phonePicks(now).list.find((x) => x.kind === 'meme');
  assert.equal(p.title, 'OLD');
  assert.equal(p.verdict, undefined, 'nothing is claimed about it');
  clean();
});

test('the odds shown on the phone are the ones the server computes', () => {
  const book = createOutcomes();
  const t0 = 1_800_000_000_000;
  for (let i = 0; i < 80; i++) {
    const at = t0 + i * MIN;
    const mint = `m${i}`;
    const score = i % 2 ? 60 : 30;
    book.observe({ kind: 'meme', mint, price: 1, at, score, factors: { flow: 1 } });
    const top = i % 4 === 1 ? 1.8 : i % 8 === 0 ? 2.4 : 0.6;
    book.step(new Map([[mint, top]]), at + 30 * MIN);
    book.step(new Map([[mint, 1]]), at + 25 * HOUR);
  }
  const s = JSON.parse(JSON.stringify(book.summary()));
  for (const score of [30, 60]) {
    const a = book.oddsFor('meme', score);
    const b = oddsOf(s, 'meme', score);
    assert.ok(a.n >= 25);
    assert.deepEqual([b.n, b.band, Math.round(b.upPct * 1e6), Math.round(b.medHi * 1e6)], [a.n, a.band, Math.round(a.upPct * 1e6), Math.round(a.medHi * 1e6)]);
  }
  assert.equal(oddsOf(s, 'meme', 75), null, 'a band with too few results says nothing');
  assert.equal(oddsOf(s, 'launch', 60), null);
  assert.equal(BANDS.length, 4);
});

test('what the user checked by hand fills the facts and raises the confidence, with its own source', () => {
  const now = Date.now();
  const F = buildFacts({ pair: { dexId: 'raydium', priceUsd: '0.001', priceNative: '0.00001', liquidity: { usd: 60000, quote: 300 }, marketCap: 1e6, fetchedAt: now }, now });
  const before = memeConfidence(F, { now });
  assert.ok(before.missing.some((x) => x.key === 'bundled'));
  const G = withManual(F, { bundled_pct: 2, dev_launch_count: 1, honeypot: false, lp_burned_or_locked: true, snipers_pct: '' }, { now });
  assert.equal(val(G, 'bundled'), 2);
  assert.equal(G.bundled.src, 'manual');
  assert.equal(val(G, 'sellable'), true);
  assert.equal(val(G, 'lpPct'), 100);
  assert.equal(val(G, 'snipers'), undefined, 'an empty field stays unknown');
  assert.ok(memeConfidence(G, { now }).pct > before.pct);
  assert.equal(val(F, 'bundled'), undefined, 'the readings themselves are not changed');
  assert.equal(val(withManual(F, { can_sell_tested: false, honeypot: false }, { now }), 'sellable'), false, 'a failed test sell beats a clean scan');
  assert.equal(withManual(null, { bundled_pct: 1 }), null);
});

test('the radar keeps the price of each reading, so a launch can be told apart from a green candle', async () => {
  let clock = 1_800_000_000_000;
  const radar = createRadar({ getSettings: () => ({ radarAlerts: false }), now: () => clock, timers: { setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {} } });
  const l = await radar.lookup(LAUNCHES[0].mint);
  assert.equal(l.trace.pts.length, 1, 'opened by hand: read once');
  clock += 30_000;
  await radar.pollMarket();
  clock += 30_000;
  await radar.pollMarket();
  assert.equal(radar.get(LAUNCHES[0].mint).trace.pts.length, 3);
  assert.equal(radar.get(LAUNCHES[0].mint).trace.pts[2].t, clock);
});
