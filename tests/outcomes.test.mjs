// Learning from results: what each judged coin did after 1, 4 and 24 hours, how
// far it went both ways, and factor weights that follow the results slowly and
// only on evidence.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import './mock-api.js';
import { setFetch, relaxLimits } from '../docs/js/data/http.js';
import { mulberry32, withPrices } from './helpers.mjs';
import { OUT, FIT, track, auc, mapWeights, learnWeights, createOutcomes, movedWeights, waitAr } from '../docs/js/engines/outcomes.js';
import { openSpot, stepSpot, markSpot, needsMark, maxUp, maxDown, spotStats, closeSpot } from '../docs/js/engines/spotPaper.js';
import { paperFromPlan, stepPaper, paperHorizons } from '../docs/js/engines/paper.js';
import { createBundleBook, BUNDLE } from '../monitor/bundles.mjs';
import { collectMessages } from '../monitor/scan.mjs';
import { createHunter } from '../monitor/hunter.mjs';

relaxLimits();
setFetch(globalThis.createMockFetch());
const MIN = 60_000;
const HOUR = 3600_000;
const T0 = 1_800_000_000_000;

test('a watched coin keeps its high, its low, which barrier fell first and three marks', () => {
  const o = { at: T0, p0: 1 };
  const path = [[5 * MIN, 1.2], [HOUR, 0.9], [3 * HOUR, 1.6], [4 * HOUR + MIN, 1.4], [20 * HOUR, 0.5], [24 * HOUR, 0.7]];
  for (const [dt, p] of path) track(o, p, T0 + dt);
  assert.deepEqual([Math.round(o.hi), Math.round(o.lo), o.first], [60, -50, 'up'], '+50% came before -30%');
  assert.deepEqual(o.marks, { h1: -10, h4: 40, h24: -30 });
  assert.equal(track({ at: T0, p0: 1 }, 0.69, T0 + MIN).first, 'down');
  assert.deepEqual(track({ at: T0, p0: 1 }, NaN, T0), { at: T0, p0: 1 }, 'no price, no claim');
});

const seen = (over = {}) => ({ kind: 'meme', mint: 'A', symbol: 'A', price: 1, at: T0, score: 60, verdict: 'enter', explosive: 'high', factors: { liquidity: 5 }, ...over });

test('a coin is watched once per 12 hours and closed after a day', () => {
  const o = createOutcomes();
  assert.equal(o.observe(seen()), true);
  assert.equal(o.observe(seen({ at: T0 + HOUR })), false);
  assert.equal(o.observe(seen({ mint: 'B', price: 0 })), false, 'no price to start from');
  assert.equal(o.observe(seen({ kind: 'launch' })), true, 'its launch record is a record of its own');
  assert.deepEqual(o.wanted(T0 + 2 * HOUR, false), [], 'after the first hour it is read less often');
  o.step(new Map([['A', 1.6]]), T0 + 30 * MIN);
  assert.equal(o.step(new Map([['A', 1.1]]), T0 + 24 * HOUR), 2);
  const s = o.summary().kinds.meme;
  assert.deepEqual([s.open, s.all.n, s.all.upPct], [0, 1, 100]);
  assert.equal(s.verdicts.enter.n, 1);
  assert.equal(s.explosive.high.n, 1);
  assert.equal(s.bands[2].n, 1, 'score 60 is in the 55-70 band');
  assert.equal(o.observe(seen({ at: T0 + 25 * HOUR })), true);
});

test('a coin that lost its price is judged on the last one, once it is silent long enough', () => {
  const o = createOutcomes();
  o.observe(seen());
  o.step(new Map([['A', 0.5]]), T0 + 22.5 * HOUR);
  assert.equal(o.step(new Map(), T0 + 24 * HOUR), 0, 'maybe the price feed is down');
  assert.equal(o.step(new Map(), T0 + 26 * HOUR), 1);
  assert.equal(o.recent()[0].stale, true);
  assert.equal(o.recent()[0].marks.h24, -50);
  // One never priced at all teaches nothing.
  o.observe(seen({ mint: 'B' }));
  o.step(new Map(), T0 + 30 * HOUR);
  assert.equal(o.summary().kinds.meme.all.n, 1);
});

test('AUC is the chance a winner scored above a loser', () => {
  assert.equal(auc([1, 2, 3, 4], [false, false, true, true]), 1);
  assert.equal(auc([4, 3, 2, 1], [false, false, true, true]), 0);
  assert.equal(auc([1, 1, 1, 1], [false, true, false, true]), 0.5);
  assert.ok(Number.isNaN(auc([1, 2], [true, true])));
});

// Results where `truth` says how each factor really counts.
function results(n, truth, seed = 3) {
  const rand = mulberry32(seed);
  return Array.from({ length: n }, (_, i) => {
    const x = { a: (rand() - 0.5) * 20, b: (rand() - 0.5) * 20, c: (rand() - 0.5) * 20 };
    const z = -0.8 + Object.entries(truth).reduce((s, [k, w]) => s + (x[k] * w) / 6, 0);
    return { at: T0 + i * MIN, x, y: rand() < 1 / (1 + Math.exp(-z)) };
  });
}

test('chance alone moves no weight; a factor that matters more, or lies, does', () => {
  const noise = results(400, {});
  assert.deepEqual(mapWeights(noise, ['a', 'b', 'c']), { a: 1, b: 1, c: 1 });
  const w = mapWeights(results(900, { a: 3, b: 1, c: -1 }), ['a', 'b', 'c']);
  assert.ok(w.a > 1.15, `the strong one rises: ${w.a}`);
  assert.ok(w.c < 0.7, `the misleading one falls: ${w.c}`);
});

test('weights move at most 0.05 at a time, inside their limits', () => {
  const list = results(900, { a: 3, b: 1, c: -1 });
  let w = {};
  const one = learnWeights(list, w);
  assert.equal(one.reason, 'moved');
  assert.ok(Object.values(one.weights).every((v) => Math.abs(v - 1) <= FIT.step + 1e-9), JSON.stringify(one.weights));
  for (let i = 0; i < 40; i++) w = learnWeights(list, w).weights;
  assert.ok(Object.values(w).every((v) => v >= FIT.lo && v <= FIT.hi), JSON.stringify(w));
  assert.equal(w.c, FIT.lo, 'and stop at the floor');
});

test('too few results, or only one kind of result, change nothing', () => {
  assert.equal(learnWeights(results(40, { a: 3 })).reason, 'wait');
  const lost = results(200, { a: 1 }).map((s) => ({ ...s, y: false }));
  assert.deepEqual([learnWeights(lost).reason, learnWeights(lost).moved], ['wait', false]);
});

test('learned weights that do worse on the newest results are pulled back', () => {
  // What was learned: only `b` counts. What the newest results say: `a` does.
  const list = results(600, { a: 3, b: 0.2, c: 0.2 });
  const r = learnWeights(list, { a: 0.5, b: 1.5, c: 1.5 });
  assert.equal(r.reason, 'rollback');
  assert.deepEqual(r.weights, { a: 0.75, b: 1.25, c: 1.25 }, 'half the way back');
  assert.ok(r.auc.was < r.auc.base);
  // A move the unseen results reject is not made: the old half says one thing, the new half the opposite.
  const turned = [...results(420, { a: 3 }), ...results(180, { a: -3 }, 9).map((s, i) => ({ ...s, at: T0 + (500 + i) * MIN }))];
  const no = learnWeights(turned);
  assert.deepEqual([no.moved, no.reason], [false, 'refused']);
});

test('the book learns twice a day, keeps its log, and survives a restart', () => {
  let o = createOutcomes();
  const extra = { perp: results(300, { a: 3 }) };
  const first = o.learn(T0, extra);
  assert.equal(first.perp.reason, 'moved');
  assert.equal(first.meme.reason, 'wait');
  assert.deepEqual(o.learn(T0 + 6 * HOUR, extra), {}, 'not again the same morning');
  o.learn(T0 + 13 * HOUR, extra);
  o = createOutcomes(JSON.parse(JSON.stringify(o.toJSON())));
  const v = o.summary().learn;
  assert.equal(v.perp.log.length, 2);
  assert.equal(movedWeights(v.perp)[0][0], 'a');
  assert.match(waitAr(v.meme), /60 نتيجة كاملة \(هلق 0\)/);
  assert.equal(waitAr(v.perp), '');
  assert.match(waitAr({ wait: { n: 90, pos: 3 }, needN: 60, needEach: 12 }), /12 ناجحة[\s\S]*3 ناجحة من 90/);
  assert.equal(o.weights().perp.a, v.perp.weights.a);
});

test('a score is shown with its own record only once the record is long enough', () => {
  const o = createOutcomes();
  const feed = (n, up) => { for (let i = 0; i < n; i++) { const m = `M${o.summary().kinds.meme.all.n}`; o.observe(seen({ mint: m, at: T0 })); o.step(new Map([[m, i < up ? 1.6 : 0.6]]), T0 + 24 * HOUR); } };
  feed(30, 9);
  assert.equal(o.oddsFor('meme', 60), null, '30 results in all');
  feed(30, 9);
  const odds = o.oddsFor('meme', 60);
  assert.equal(odds.n, 60);
  assert.ok(Math.abs(odds.upPct - 30) < 0.01);
  assert.equal(o.oddsFor('meme', 80), null, 'nothing ever scored that high');
});

test('a paper trade keeps its best and worst, and is marked even after it closed', () => {
  let t = openSpot({ kind: 'meme', mint: 'A', price: 1, at: T0, stopPct: 30, tier: 'enter' });
  t = stepSpot(t, 1.8, T0 + 30 * MIN);
  t = stepSpot(t, 0.65, T0 + 50 * MIN);
  assert.equal(t.status, 'closed');
  assert.deepEqual([Math.round(maxUp(t)), Math.round(maxDown(t))], [80, -35]);
  assert.equal(needsMark(t, T0 + 50 * MIN), true);
  for (const [h, p] of [[1, 0.8], [4, 1.5], [24, 3]]) t = markSpot(t, p, T0 + h * HOUR);
  assert.deepEqual(t.marks, { h1: -20, h4: 50, h24: 200 });
  assert.equal(needsMark(t, T0 + 24 * HOUR), false);
  const other = closeSpot(openSpot({ mint: 'B', price: 1, at: T0, tier: 'test' }), 0.5, T0 + HOUR, 'time');
  const s = spotStats([t, other]);
  assert.deepEqual([s.byTier.enter.n, s.byTier.test.n], [1, 1], 'suitable ones and tests are counted apart');
  assert.deepEqual([s.horizons.h24.n, s.horizons.h24.winRate, s.horizons.h1.winRate], [1, 100, 0]);
  assert.ok(s.avgUpPct > 0 && s.avgDownPct < 0);
});

test('a leverage paper trade keeps how far it went for and against, and its marks', () => {
  const plan = { side: 'long', entry: 100, limitEntry: 100, stop: 98, stopPct: 2, target: 104, targets: [102, 104] };
  const res = { coin: 'BTC', tf: '15m', quality: 'strong', signal: { strategy: 'x', time: T0, side: 'long' }, plan };
  const tr = paperFromPlan(res, { now: T0, score: 66, factors: { oos: 9 } });
  const bars = Array.from({ length: 14 }, (_, i) => ({ t: T0 + i * 5 * MIN, o: 100, h: 101, l: 99, c: 100.5 }));
  const last = stepPaper(tr, bars);
  assert.deepEqual([last.score, last.f.oos], [66, 9]);
  assert.deepEqual([last.mfeR, last.maeR, last.marks.h1], [0.5, -0.5, 0.25]);
  const h = paperHorizons([last]);
  assert.deepEqual([h.marks.h1.n, h.marks.h1.winRate], [1, 100]);
});

test('first blocks are read once, holdings again later, and a doubtful reading is not a clean one', async () => {
  let t = T0;
  let reads = 0;
  const results2 = { clean: { bundlePct: 3, bundleNowPct: 2, accounts: ['x'], supply: 100, partial: false }, half: { bundlePct: 4, partial: true }, big: { bundlePct: 40, partial: true, accounts: [], supply: 100 }, old: { tooMany: true }, bad: { error: 'rpc' } };
  const book = createBundleBook({ now: () => t, read: async (m) => { reads += 1; return results2[m]; }, held: async () => 1, log: { warn() {} } });
  const got = await book.fill(['clean', 'half', 'big', 'old', 'bad']);
  assert.deepEqual([...got.keys()], ['clean', 'big'], 'a partial read counts only when it already shows a bundle');
  assert.deepEqual(got.count, { read: 2, refreshed: 0, failed: 3 });
  assert.equal(book.facts('clean').bundled, 2);
  assert.equal(book.facts('half'), null);
  await book.fill(['clean', 'half', 'big', 'old', 'bad']);
  assert.equal(reads, 5, 'nothing is due again at once');
  t += BUNDLE.retryMs;
  await book.fill(['bad', 'old']);
  assert.equal(reads, 6, 'a failure is tried again later, a coin with too many trades is not');
  t += BUNDLE.refreshMs;
  assert.equal((await book.fill(['clean'])).count.refreshed, 1);
  assert.equal(book.facts('clean').bundled, 1, 'what they still hold');
  assert.deepEqual(Object.keys(book.recent(t)), ['clean'], 'the app gets whole readings only');
});

test('only a signal that suits an entry is sent when the settings say so', () => {
  const row = (mint, key) => ({ mint, symbol: mint, name: mint, priceUsd: 1, liq: 1e5, vol: { h1: 1 }, chg: { h1: 1 }, screen: { level: 'passed', ar: {}, warnings: [] }, plan: { stage: 'zone', stageText: '', entry: 1, stop: 0.7, slPct: 30, zone: { lo: 0.9, hi: 1.1 }, ladder: [] }, judge: { score: 50, verdict: { key, ar: key, why: [], need: '' }, parts: [], confidence: { pct: 80, level: 'high', missing: [] }, explosive: { score: 1, ar: '', why: [] }, risk: { ar: '' } } });
  const ask = (onlySuitable) => collectMessages({ perps: null, memes: { rows: [row('AAA', 'enter'), row('BBB', 'wait')] }, config: { memeLevels: ['passed'], onlySuitable }, state: {}, url: '' }).map((x) => x.key.split('|')[1]);
  assert.deepEqual(ask(true), ['AAA']);
  assert.deepEqual(ask(false), ['AAA', 'BBB']);
});

test('the hunter watches every coin a scan judged, and buys only where the plan says to', async (ctx) => {
  let t = T0;
  setFetch(withPrices({ ENTER: 1, TEST: 1, CHASE: 1, AVOID: 1 }, globalThis.createMockFetch()));
  ctx.after(() => setFetch(globalThis.createMockFetch()));
  const dir = mkdtempSync(join(tmpdir(), 'out-'));
  const judge = (key, red = []) => ({ score: key === 'enter' ? 60 : 45, verdict: { key }, confidence: { pct: 80, level: 'high', missing: [], stale: [], conflicts: [], sources: [] }, explosive: { level: 'medium', why: [] }, points: { liquidity: 4 }, red, parts: [], limits: [] });
  const row = (mint, key, stage, level = 'passed', red) => ({ mint, symbol: mint, name: mint, priceUsd: 1, screen: { level }, plan: { stage, slPct: 30 }, judge: judge(key, red) });
  const rows = [row('ENTER', 'enter', 'zone'), row('TEST', 'wait', 'zone', 'incomplete'), row('CHASE', 'wait', 'chasing'), row('AVOID', 'risky', 'zone', 'avoid', [{ key: 'devSold' }])];
  const h = createHunter({ radar: null, dir, now: () => t, feeds: [], log: { warn() {} } });
  // The rows are judged again from their facts while ranking; keep the ones given here.
  h.onScan({ memes: { at: t, rows: rows.map((r) => ({ ...r, facts: null })) }, perps: { at: t, results: [] }, state: {} });
  await h.tick();
  const s = h.snapshot();
  assert.equal(s.outcomes.kinds.meme.open, 4, 'the avoided one too: was it right to stay away?');
  assert.deepEqual(s.paper.spot.open.map((x) => [x.symbol, x.tier]).sort(), [['ENTER', 'enter'], ['TEST', 'test']]);
  h.save();
  const again = createHunter({ radar: null, dir, now: () => t, feeds: [] });
  assert.equal(again.snapshot().outcomes.kinds.meme.open, 4, 'kept on the server\'s disk');
  rmSync(dir, { recursive: true, force: true });
});
