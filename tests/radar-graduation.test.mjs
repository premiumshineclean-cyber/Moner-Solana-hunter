// A graduated coin is bought on a retest of its graduation level, not at the
// price it has run to: the plan's numbers start from that level and a price far
// above it is called out. Each unknown safety item says why it is unknown, so a
// check that ran is never shown as "not checked yet".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as R from '../docs/js/engines/radar.js';

const NOW = 1_800_000_000_000;
const MINT = 'GdCat11111111111111111111111111111111111pump';
const DEV = 'Dev1111111111111111111111111111111111111111';
const SOL = 180; // USD per SOL
const GRAD = (R.PUMP.gradMcapSol / R.PUMP.supply) * SOL; // USD per token at graduation
const near = (a, b) => Math.abs(a - b) <= Math.abs(b) * 1e-12;
const market = (priceUsd, over = {}) => ({ dex: 'pumpswap', priceUsd, solUsd: SOL, mcapUsd: priceUsd * 1e9, buysM5: 0, sellsM5: 0, volM5: 0, chgM5: 0, chgH1: 0, links: [], ...over });
const graduated = (priceUsd) => ({ ...R.stubLaunch(MINT, NOW - 9 * 60_000, 'other'), migrated: true, market: market(priceUsd) });
const settings = { accountUsd: 1000, memeAllocPct: 15, memePerTradePct: 10, launchSizePct: 50 };
const created = (forensics, over = {}) => ({
  ...R.stubLaunch(MINT, NOW - 60_000, 'created'),
  creator: DEV, creatorCount: 1, cloneCount: 0, metaStatus: 'ok', meta: { twitter: 'https://x.com/goodcat' }, devBuyTokens: 30_000_000, forensics, ...over,
});
const fz = (over = {}) => ({ dev: DEV, bundlePct: 2, sniperPct: 3, top10Pct: 20, devSold: false, devBoughtPct: 3, read: 6, missing: 0, partial: false, ...over });
const whyOf = (items, text) => items.find((x) => x.text.includes(text)).why;

test('the graduation price follows the curve and the SOL price', () => {
  assert.ok(near(R.gradPriceUsd(SOL), GRAD));
  assert.ok(near(R.gradPriceUsd(SOL) * R.PUMP.supply, R.PUMP.gradMcapSol * SOL));
  assert.ok(Number.isNaN(R.gradPriceUsd(NaN)));
  assert.ok(Number.isNaN(R.gradPriceUsd(0)));
  assert.ok(near(R.gradMultiple(graduated(GRAD * 7)), 7));
  assert.ok(Number.isNaN(R.gradMultiple({ ...graduated(GRAD * 7), migrated: false })), 'only for a graduated coin');
});

test("a graduated coin's plan starts from the graduation level, not today's price", () => {
  const price = GRAD * 7;
  const p = R.launchPlan(graduated(price), settings, NOW, price);
  assert.equal(p.levels.anchor, 'graduation');
  assert.ok(near(p.levels.entry, GRAD));
  assert.ok(near(p.levels.x2, GRAD * 2));
  assert.ok(near(p.levels.x4, GRAD * 4));
  assert.ok(near(p.levels.stop, GRAD * 0.7));
  assert.ok(near(p.levels.price, price));
  assert.ok(near(p.levels.above, 7));
  assert.equal(p.entry[0].rule, R.RULES.migrationRetest);
  assert.ok(p.entry.some((e) => e.text.includes('7.0x') && e.text.includes('لا تطارد')), 'far above the level: do not chase');
});

test('near or below the graduation level the plan says which', () => {
  const nearP = R.launchPlan(graduated(GRAD * 1.2), settings, NOW, GRAD * 1.2);
  assert.equal(nearP.levels.anchor, 'graduation');
  assert.ok(!nearP.entry.some((e) => e.text.includes('لا تطارد')));
  assert.ok(nearP.entry.some((e) => e.text.includes('قريب من مستوى التخرج')));
  const below = R.launchPlan(graduated(GRAD * 0.6), settings, NOW, GRAD * 0.6);
  assert.ok(below.entry.some((e) => e.text.includes('تحت مستوى التخرج')));
  assert.ok(!below.entry.some((e) => e.text.includes('قريب من مستوى التخرج')));
});

test('without a SOL price a graduated plan falls back to the given price as an example', () => {
  const l = graduated(GRAD * 3);
  l.market.solUsd = NaN;
  const p = R.launchPlan(l, settings, NOW, GRAD * 3);
  assert.equal(p.levels.anchor, 'price');
  assert.ok(near(p.levels.entry, GRAD * 3));
});

test('a launch on the curve keeps its plan from the given price', () => {
  const l = { ...created(null), market: market(0.00004, { dex: 'pumpfun' }) };
  const p = R.launchPlan(l, settings, NOW, 0.00004);
  assert.equal(p.levels.anchor, 'price');
  assert.equal(p.levels.x2, 0.00008);
});

test('the score warns, without changing, when a graduated coin runs far above its level', () => {
  const far = R.scoreLaunch(graduated(GRAD * 7), { now: NOW });
  const close = R.scoreLaunch(graduated(GRAD * 1.2), { now: NOW });
  assert.equal(far.score, close.score);
  const w = far.flags.find((f) => f.level === 'warn' && f.text.includes('مستوى التخرج'));
  assert.ok(w, 'the warning is there');
  assert.ok(w.text.includes('7.0x'));
  assert.equal(w.rule, R.RULES.migrationRetest);
  assert.ok(!close.flags.some((f) => f.text.includes('فوق مستوى التخرج')));
});

test('each unknown safety item says why it is unknown', () => {
  let items = R.checklist(created(null));
  assert.equal(whyOf(items, 'المجمّعة'), 'pending');
  assert.equal(whyOf(items, 'ما باع'), 'pending');
  assert.equal(whyOf(items, 'أعلى 10'), 'pending');
  assert.equal(whyOf(R.checklist(created({ running: true })), 'المجمّعة'), 'pending');
  assert.equal(whyOf(R.checklist(created({ error: 'x' })), 'المجمّعة'), 'failed');
  assert.equal(whyOf(R.checklist(created({ tooMany: true })), 'القنّاصون'), 'failed');
  items = R.checklist(created(fz({ partial: true, read: 11, missing: 6 })));
  assert.equal(whyOf(items, 'المجمّعة'), 'partial');
  assert.equal(whyOf(items, 'القنّاصون'), 'partial');
  assert.equal(whyOf(R.checklist(created(fz({ top10Pct: NaN }))), 'أعلى 10'), 'failed');
  assert.equal(whyOf(R.checklist(created(null, { metaStatus: 'pending', meta: null })), 'تويتر'), 'pending');
  items = R.checklist(created(fz()));
  assert.ok(items.every((x) => x.ok !== null && !('why' in x)), 'a passed or failed item carries no reason');
  for (const why of ['pending', 'failed', 'partial', 'unseen', 'nodev']) assert.ok(R.CHECK_WHY_AR[why], `${why} has words`);
});

test('a coin first seen at graduation: its launch was not seen and its developer is unknown', () => {
  const l = graduated(GRAD * 2);
  l.forensics = fz({ dev: '', partial: true, devSold: null, devBoughtPct: NaN, read: 11, missing: 6, top10Pct: NaN });
  const items = R.checklist(l);
  assert.equal(whyOf(items, '3 إطلاقات'), 'unseen');
  assert.equal(whyOf(items, 'نفس الاسم'), 'unseen');
  assert.equal(whyOf(items, 'اشترى 5%'), 'nodev');
  assert.equal(whyOf(items, 'ما باع'), 'nodev');
  assert.equal(whyOf(items, 'المجمّعة'), 'partial');
  assert.equal(whyOf(items, 'أعلى 10'), 'failed');
  assert.equal(whyOf(items, 'تويتر'), 'failed', 'no metadata and no links on DexScreener');
});
