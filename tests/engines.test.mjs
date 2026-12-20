import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import './mock-api.js';
import { setFetch, relaxLimits, health, clearCache } from '../docs/js/data/http.js';
import { scanPerps, marketDetail, perpPlan } from '../docs/js/engines/perps.js';
import { scanMemes, analyzeToken, passesFilters, MEME_DEFAULTS } from '../docs/js/engines/memes.js';
import { memePlan, impulse, roundLevels } from '../docs/js/engines/memePlan.js';
import { liquidationPrice, mmrFromMaxLeverage } from '../docs/js/ta/risk.js';

const M = globalThis.MOCK_MINTS;

before(() => {
  relaxLimits();
  setFetch(globalThis.createMockFetch());
});

test('perps scan covers the main markets, skips delisted ones and plans safe leverage', async () => {
  const r = await scanPerps({ settings: { top: 3, bars: 800 } });
  const coins = r.results.map((x) => x.coin);
  for (const c of ['BTC', 'ETH', 'SOL']) assert.ok(coins.includes(c), c);
  assert.ok(!coins.includes('OLDCOIN'));
  assert.ok(r.results.every((x) => !x.error), JSON.stringify(r.results.filter((x) => x.error)));
  for (const x of r.results) {
    assert.equal(Object.keys(x.evals).length, 4);
    if (!x.plan) continue;
    const p = x.plan;
    assert.ok(p.leverage <= p.safeLeverage && p.safeLeverage <= x.market.maxLeverage);
    const stopDist = Math.abs(p.entry - p.stop);
    const liqDist = Math.abs(p.entry - liquidationPrice({ entry: p.entry, leverage: p.safeLeverage, side: p.side, mmr: mmrFromMaxLeverage(x.market.maxLeverage) }));
    assert.ok(liqDist >= 1.5 * stopDist * 0.999 || p.safeLeverage === 1, `${x.coin} liq ${liqDist} stop ${stopDist}`);
    assert.ok(p.size.margin <= 1000 + 1e-9);
  }
  const rankKey = r.results.map((x) => (x.signal ? 1 : 0));
  assert.deepEqual(rankKey, rankKey.slice().sort((a, b) => b - a), 'signals rank first');
});

test('BTC at 40x: liquidation sits about 1.27% away and the plan says so', () => {
  const sig = { side: 'long', price: 100000, stop: 99000, target: 102000, targets: [101000, 102000, 103000] };
  const p = perpPlan(sig, { price: 100000, maxLeverage: 40, funding: 0.0000125, accountUsd: 1000, riskPct: 1, levCap: 40, feePct: 0.095 });
  assert.ok(Math.abs(p.liqAtMaxPct - 1.2658) < 0.001);
  assert.equal(p.liqBeforeStopAtMax, false);
  assert.ok(p.safeLeverage < 40);
  assert.ok(Math.abs(p.feeR - 0.1919) < 1e-9, 'two fills of 0.095% against a 1% stop cost 0.19R');
  assert.ok(p.funding8h > 0);
});

test('market detail adds the order book and full backtests', async () => {
  const d = await marketDetail('BTC', { bars: 800 });
  assert.ok(d.ctx && d.ctx.n > 300);
  assert.ok(d.book && d.book.imbalance >= -1 && d.book.imbalance <= 1);
  assert.ok(Array.isArray(Object.values(d.evals)[0].trades));
});

test('meme scan filters, screens and ranks', async () => {
  clearCache();
  const r = await scanMemes({ settings: { screenTop: 10 } });
  const by = Object.fromEntries([...r.rows, ...r.others].map((x) => [x.mint, x]));
  assert.ok(!by[M.young], 'too young is filtered');
  assert.equal(by[M.rug].screen.level, 'avoid');
  const firstAvoid = r.rows.findIndex((x) => x.screen.level === 'avoid');
  assert.ok(firstAvoid > 0 && r.rows.slice(firstAvoid).every((x) => x.screen.level === 'avoid'), 'failed tokens rank last');
  assert.equal(by[M.pass].screen.level, 'caution');
  assert.equal(by[M.pass].sources.bundled_pct, 'trench');
  assert.equal(by[M.pass].dexId, 'pumpfun', 'busiest pair wins over a tiny pool');
  assert.equal(by[M.moon].plan.stage, 'chasing');
  assert.ok(by[M.wash].screen.ar.notes.some((n) => n.includes('تداول وهمي')));
  assert.equal(by[M.nosoc].input.has_socials, undefined, 'no profile means unknown, not "no socials"');
  assert.ok(r.rows.every((x) => x.score >= 0 && x.score <= 100));
});

test('token analysis finds the retracement zone', async () => {
  const t = await analyzeToken(M.pass);
  assert.equal(t.plan.stage, 'zone');
  assert.ok(t.plan.zone.lo < t.priceUsd && t.priceUsd < t.plan.zone.hi);
  assert.ok(t.plan.slPct >= 15 && t.plan.slPct <= 30);
  assert.equal(t.plan.ladder[0].price, t.plan.entry * 2);
  await assert.rejects(analyzeToken('not-a-mint'));
});

test('a source outage degrades to an incomplete screen and is recorded', async () => {
  clearCache();
  setFetch(globalThis.createMockFetch({ failHosts: ['api.rugcheck.xyz', 'trench.bot'] }));
  try {
    const t = await analyzeToken(M.pass);
    assert.equal(t.screen.level, 'incomplete');
    assert.ok(t.errors.some((e) => e.startsWith('RugCheck')));
    assert.ok(health.rugcheck.fail >= 1);
  } finally {
    setFetch(globalThis.createMockFetch());
    clearCache();
  }
});

test('plan helpers', () => {
  assert.deepEqual(roundLevels(62000), { support: 50e3, resistance: 100e3 });
  const c = [1, 2, 5, 4, 3, 2.5].flatMap((p, k) => Array.from({ length: 5 }, (_, j) => ({ t: k * 5 + j, o: p, h: p * 1.01, l: p * 0.99, c: p, v: 1 })));
  const imp = impulse(c);
  assert.ok(Math.abs(imp.high - 5.05) < 1e-9 && Math.abs(imp.low - 0.99) < 1e-9);
  const p = memePlan({ price: 3, candles: c, pair: { priceChange: { h1: 0 } }, screenLevel: 'avoid' });
  assert.equal(p.stage, 'avoid');
  assert.ok(passesFilters({ dexId: 'pumpfun', mcap: 60000, liq: NaN, vol: { h1: 5000 }, ageMin: 100 }, MEME_DEFAULTS));
});
