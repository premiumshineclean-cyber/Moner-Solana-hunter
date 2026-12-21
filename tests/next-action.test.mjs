// The home screen's one decision: a position near liquidation first, then the
// strongest backtested leverage signal, then a launch that passed every safety
// item while still early, then a meme that passed the safety screen, else wait.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextAction, launchReady, LAUNCH_FRESH_MS } from '../docs/js/engines/nextAction.js';
import { parseGlobal } from '../docs/js/data/solana.js';

const NOW = 1_800_000_000_000;
const DEV = 'Dev1111111111111111111111111111111111111111';
const perp = (coin, quality, over = {}) => ({
  coin, quality, signal: { status: 'valid', side: 'long', strategy: 's1' }, plan: { entry: 100, stop: 95, targets: [110], safeLeverage: 5 }, ...over,
});
const goodLaunch = (over = {}) => ({
  mint: 'GdCat11111111111111111111111111111111111pump', symbol: 'GCAT', seen: 'created', createdAt: NOW - 5 * 60_000, creator: DEV,
  creatorCount: 1, cloneCount: 0, metaStatus: 'ok', meta: { twitter: 'https://x.com/goodcat' }, devBuyTokens: 30_000_000,
  forensics: { dev: DEV, bundlePct: 2, sniperPct: 3, top10Pct: 20, devSold: false, devBoughtPct: 3, partial: false },
  verdict: 'promising', stage: 'early', score: 82, flags: [{ level: 'good', text: 'x' }], migrated: false, ...over,
});

test('a position near liquidation comes first', () => {
  const a = nextAction({
    positions: [{ coin: 'ETH', side: 'long', liqDistPct: 12 }, { coin: 'BTC', side: 'short', liqDistPct: 3 }],
    liqAlertPct: 5, perps: [perp('SOL', 'strong')], now: NOW,
  });
  assert.equal(a.kind, 'position');
  assert.equal(a.coin, 'BTC');
  assert.equal(a.tone, 'danger');
  assert.equal(a.href, '#/positions');
});

test('then the strongest valid leverage signal, one per cluster', () => {
  const cl = { members: ['ETH', 'SOL'], pick: 'SOL' };
  const a = nextAction({
    positions: [{ coin: 'ETH', side: 'long', liqDistPct: 12 }], liqAlertPct: 5,
    perps: [perp('DOGE', 'medium'), perp('ETH', 'strong', { cluster: cl }), perp('SOL', 'strong', { cluster: cl })], now: NOW,
  });
  assert.equal(a.kind, 'perp');
  assert.equal(a.coin, 'SOL');
  assert.equal(a.side, 'long');
  assert.equal(a.href, '#/perp/SOL');
  const none = nextAction({
    perps: [perp('X', 'weak'), perp('Y', 'strong', { signal: { status: 'stopped', side: 'long' } }), perp('Z', 'strong', { plan: null })], now: NOW,
  });
  assert.equal(none.kind, 'wait');
});

test('a launch only when it is early, unflagged and passed every safety item', () => {
  assert.equal(launchReady(goodLaunch(), NOW), true);
  assert.equal(launchReady(goodLaunch({ forensics: { ...goodLaunch().forensics, partial: true } }), NOW), false, 'a partial read is not a pass');
  assert.equal(launchReady(goodLaunch({ flags: [{ level: 'warn', text: 'chase' }] }), NOW), false);
  assert.equal(launchReady(goodLaunch({ migrated: true, stage: 'migrated' }), NOW), false);
  assert.equal(launchReady(goodLaunch({ createdAt: NOW - LAUNCH_FRESH_MS - 1 }), NOW), false);
  assert.equal(launchReady(goodLaunch({ verdict: 'watch' }), NOW), false);
  assert.equal(launchReady(goodLaunch({ devBuyTokens: 120_000_000 }), NOW), false, 'a failed safety item');
  const a = nextAction({ launches: [goodLaunch({ score: 75, symbol: 'LOW' }), goodLaunch()], now: NOW });
  assert.equal(a.kind, 'launch');
  assert.equal(a.symbol, 'GCAT');
  assert.equal(a.score, 82);
  assert.equal(a.href, `#/launch/${goodLaunch().mint}`);
});

test('then a meme that passed the safety screen, else wait with what was checked', () => {
  const memes = [{ mint: 'M1', symbol: 'AAA', screen: { level: 'caution' } }, { mint: 'M2', symbol: 'BBB', screen: { level: 'passed' } }];
  const a = nextAction({ memes, now: NOW });
  assert.equal(a.kind, 'meme');
  assert.equal(a.mint, 'M2');
  assert.equal(a.symbol, 'BBB');
  assert.equal(a.href, '#/meme/M2');
  const w = nextAction({ perps: [perp('X', 'weak')], launches: [goodLaunch({ verdict: 'weak' })], memes: [{ mint: 'M1', screen: { level: 'incomplete' } }], now: NOW });
  assert.equal(w.kind, 'wait');
  assert.equal(w.tone, 'wait');
  assert.deepEqual(w.counts, { perps: 1, launches: 1, memes: 1 });
});

test('among memes that passed, one in its entry zone beats one that is flying, and a broken chart is skipped', () => {
  const memes = [
    { mint: 'A', symbol: 'FLY', screen: { level: 'passed' }, plan: { stage: 'chasing' } },
    { mint: 'B', symbol: 'BRK', screen: { level: 'passed' }, plan: { stage: 'broken' } },
    { mint: 'C', symbol: 'ZON', screen: { level: 'passed' }, plan: { stage: 'zone' } },
  ];
  assert.equal(nextAction({ memes, now: NOW }).mint, 'C');
  assert.equal(nextAction({ memes: memes.slice(0, 2), now: NOW }).mint, 'A');
  assert.equal(nextAction({ memes: [memes[1]], now: NOW }).kind, 'wait');
});

test('the whole-market numbers are read and checked', () => {
  const g = parseGlobal({ data: { total_market_cap: { usd: 3.2e12 }, market_cap_change_percentage_24h_usd: -1.44, market_cap_percentage: { btc: 57.1 } } });
  assert.equal(g.mcapUsd, 3.2e12);
  assert.equal(g.chg24, -1.44);
  assert.equal(g.btcDom, 57.1);
  assert.equal(parseGlobal({}), null);
  assert.equal(parseGlobal(null), null);
  assert.equal(parseGlobal({ data: { total_market_cap: { usd: 'x' } } }), null);
  assert.ok(Number.isNaN(parseGlobal({ data: { total_market_cap: { usd: 1e12 } } }).btcDom), 'a missing share stays unknown');
});
