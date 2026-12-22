// The home screen's one decision: a position near liquidation first, then the
// first trade the scoring itself calls suitable for an entry, else wait, with
// the closest one. It keeps no rules of its own: whatever may not be the
// decision has to be stopped by the score, and the launch test checks it is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextAction } from '../docs/js/engines/nextAction.js';
import { launchPick, LAUNCH_PICK_MS } from '../docs/js/engines/picks.js';
import { noteTrace } from '../docs/js/engines/launchTrace.js';
import { scoreLaunch } from '../docs/js/engines/radar.js';
import { parseGlobal } from '../docs/js/data/solana.js';

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const pick = (title, score, key) => ({ kind: 'meme', title, score, href: `#/meme/${title}`, verdict: key ? { key } : undefined });

test('a position near liquidation comes first, the nearest one', () => {
  const a = nextAction({
    positions: [{ coin: 'ETH', side: 'long', liqDistPct: 4 }, { coin: 'BTC', side: 'short', liqDistPct: 3 }, { coin: 'SOL', side: 'long', liqDistPct: NaN }],
    liqAlertPct: 5,
    picks: [pick('GEM', 80, 'enter')],
  });
  assert.deepEqual([a.kind, a.coin, a.tone, a.href], ['position', 'BTC', 'danger', '#/positions']);
  assert.equal(nextAction({ positions: [{ coin: 'ETH', side: 'long', liqDistPct: 12 }], liqAlertPct: 5 }).kind, 'wait', 'far from it is no alarm');
});

test('then the first trade called suitable, whatever scored above it', () => {
  const a = nextAction({ picks: [pick('RISKY', 82, 'risky'), pick('LATER', 70, 'wait'), pick('GOOD', 61, 'enter'), pick('ALSO', 58, 'enter')] });
  assert.deepEqual([a.kind, a.pick.title, a.tone, a.href], ['trade', 'GOOD', 'go', '#/meme/GOOD']);
  // A server from before the recommendations sends a score alone.
  assert.equal(nextAction({ picks: [pick('OLD', 71)] }).pick?.title, 'OLD');
  assert.equal(nextAction({ picks: [pick('OLD', 54)] }).kind, 'wait');
  assert.equal(nextAction({ picks: [pick('ODD', 54, 'toString')] }).kind, 'wait', 'an unknown word is no recommendation: the score decides');
});

test('else wait, and name the closest', () => {
  const a = nextAction({ picks: [pick('NEAR', 54, 'wait'), pick('FAR', 20, 'wait')] });
  assert.deepEqual([a.kind, a.tone, a.closest.title], ['wait', 'wait', 'NEAR']);
  assert.deepEqual([nextAction().kind, nextAction().closest], ['wait', null]);
});

// A launch six minutes old that passed everything and came back from its high.
function launch(over = {}) {
  const l = {
    mint: 'GdCat11111111111111111111111111111111111pump', symbol: 'GCAT', seen: 'created', createdAt: NOW - 6 * MIN, creatorCount: 1, cloneCount: 0, migrated: false,
    metaStatus: 'ok', meta: { twitter: 'https://x.com/goodcat', telegram: 'https://t.me/goodcat', website: 'https://good.cat' }, devBuyTokens: 20_000_000,
    forensics: { bundlePct: 2, sniperPct: 3, top10Pct: 20, devSold: false, devBoughtPct: 2, partial: false, bundlePartial: false, sniperPartial: false, checkedAt: NOW },
  };
  [1, 3, 4, 2.2, 1.9, 2.1].forEach((p, i, all) => {
    const at = NOW - (all.length - 1 - i) * 30_000;
    l.market = { priceUsd: p, buysM5: 60, sellsM5: 20, volM5: 9000, mcapUsd: 40_000, chgM5: 12, links: [], at };
    noteTrace(l, at);
  });
  Object.assign(l, over);
  return Object.assign(l, scoreLaunch(l, { now: NOW }));
}
const decided = (l) => nextAction({ picks: [launchPick(l, NOW)].filter(Boolean) }).kind;

test('a launch is the decision only when it is early, unflagged and passed every item', () => {
  const fz = launch().forensics;
  assert.equal(decided(launch()), 'trade');
  assert.equal(decided(launch({ forensics: { ...fz, partial: true, bundlePartial: true, sniperPartial: true } })), 'wait', 'a partial read is not a pass');
  assert.equal(decided(launch({ forensics: null })), 'wait', 'nor is no read at all');
  assert.equal(decided(launch({ devBuyTokens: 120_000_000 })), 'wait', 'a failed item');
  assert.equal(decided(launch({ symbol: 'BONK' })), 'wait', 'a flagged one');
  assert.equal(decided(launch({ migrated: true })), 'wait', 'no longer early');
  assert.equal(decided(launch({ createdAt: NOW - LAUNCH_PICK_MS - 1 })), 'wait', 'too old to be news');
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
