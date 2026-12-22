// The scoring core: what each factor adds or takes, the ceilings nothing can
// make up for, the plain recommendation, and the separate explosive figure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './mock-api.js';
import { setFetch, relaxLimits, clearCache } from '../docs/js/data/http.js';
import { buildFacts, memeConfidence, MEME_FIELDS } from '../docs/js/engines/facts.js';
import { fact } from '../docs/js/engines/quality.js';
import { judgeMeme, memeFactors, MEME_FACTORS, SCORE_BASE, ENTER_MIN, VERDICTS, verdictOf, tally, weightOf, redLines, finishExplosive, explosiveLevel } from '../docs/js/engines/score.js';
import { marketRegime, regimeSpotPts, regimePerpPts } from '../docs/js/engines/regime.js';
import { noteTrace, traceShape, traceLevels } from '../docs/js/engines/launchTrace.js';
import { judgeLaunch, launchConfidence, perpExplosive } from '../docs/js/engines/judge.js';
import { launchPick, perpPick, memePick, buildPicks, PICK_CAP } from '../docs/js/engines/picks.js';
import { leverageTable } from '../docs/js/engines/leverage.js';
import { memePlan } from '../docs/js/engines/memePlan.js';
import { scanMemes, chartRows, judgeRows, sortRows } from '../docs/js/engines/memes.js';
import { launchForensics, firstBlock, pumpCurve } from '../docs/js/data/chain.js';
import { scoreLaunch } from '../docs/js/engines/radar.js';

relaxLimits();
setFetch(globalThis.createMockFetch());
const NOW = 1_800_000_000_000;
const MIN = 60_000;
const DAY = 86_400_000;

// A coin with everything right: a week old, burned liquidity, spread holders,
// real buyers, a clean first block, and the price inside its entry zone.
const F = (over = {}) => {
  const f = (v, src = 'dexscreener', shelf = 'live') => fact(v, src, NOW, shelf);
  const base = {
    curve: false, price: f(0.001), mcap: f(1.2e6), liq: f(160_000), exitLiq: f(80_000), liqChg: f(3, 'jupiter'),
    top10: f(14, 'rugcheck', 'slow'), maxHolder: f(2.1, 'rugcheck', 'slow'), holders: f(2400, 'rugcheck', 'slow'), holderChg: f(3, 'jupiter'),
    mintRevoked: f(true, 'chain', 'fixed'), freezeRevoked: f(true, 'chain', 'fixed'), lpPct: f(100, 'rugcheck', 'slow'),
    buyers: f(210, 'geckoterminal'), uniqueBuys: f(0.66, 'geckoterminal'), buyerShare: f(0.6, 'geckoterminal'), organic: f(0.4, 'jupiter'), organicLabel: f('high', 'jupiter'),
    txH1: f(500), txBuyShare: f(0.6), vol_m5: f(9000), vol_h1: f(90_000), vol_h6: f(400_000), vol_h24: f(900_000), chg_h1: f(8), chg_h24: f(40),
    devPct: f(0.8, 'rugcheck', 'slow'), devLaunches: f(1, 'rugcheck', 'slow'), devRugs: f(0, 'trench', 'slow'),
    bundled: f(1.5, 'chain', 'fixed'), snipers: f(3, 'chain', 'fixed'), createdAt: f(NOW - 6 * DAY, 'dexscreener', 'fixed'),
  };
  const out = { ...base, ...Object.fromEntries(Object.entries(over).map(([k, v]) => [k, v === null || typeof v === 'boolean' && k === 'curve' ? v : typeof v === 'object' ? v : f(v)])) };
  for (const k of Object.keys(out)) if (out[k] === null) delete out[k];
  return out;
};
const PLAN = { stage: 'zone', stageText: 'داخل منطقة الدخول والحجم يرجع', entry: 0.001, stop: 0.00078, slPct: 22, zone: { lo: 0.00095, hi: 0.00105 }, impulse: { high: 0.0016 }, targets: [{ px: 0.0016, x: 1.6 }, { px: 0.002, x: 2 }] };
const meme = (facts = {}, over = {}) => ({ mint: 'M', symbol: 'GEM', priceUsd: 0.001, facts: F(facts), plan: PLAN, screen: { level: 'passed', warnings: [], ar: { unknown_required: [], hard_red_flags: [] } }, socials: [{}, {}], websites: [{}], pair: { info: {}, fetchedAt: NOW }, tags: [], ...over });
const on = { score: 60, level: 'on', ar: 'السوق مساعد', at: NOW, parts: [{ text: 'SOL صاعد' }] };
const judge = (m, o = {}) => {
  const regime = o.regime === undefined ? on : o.regime;
  return judgeMeme(m, { now: NOW, regime, confidence: memeConfidence(m.facts, { now: NOW, chart: Boolean(m.plan?.impulse), regime }), ...o });
};

test('a clean coin in its zone is suitable, with reasons, levels and full confidence', () => {
  const j = judge(meme());
  assert.equal(j.verdict.key, 'enter');
  assert.equal(j.verdict.ar, 'مناسبة للدخول');
  assert.ok(j.score >= 70 && j.score <= PICK_CAP.meme, `${j.score}`);
  assert.ok(j.verdict.why.length >= 1 && j.verdict.why.every((x) => x.length > 5));
  assert.equal(j.confidence.level, 'high');
  assert.equal(j.levels.entry, 0.001);
  assert.ok(j.levels.stop < j.levels.entry && j.levels.targets[0].px > j.levels.entry);
  assert.ok(Math.abs(j.levels.rr - 0.6 / 0.22) < 1e-9);
  assert.equal(j.risk.level, 'medium', 'old, liquid and fully screened');
  assert.ok(j.parts.every((p) => MEME_FACTORS[p.key] && p.pts >= MEME_FACTORS[p.key].min && p.pts <= MEME_FACTORS[p.key].max));
});

test('each of the nine questions moves the score the right way', () => {
  const s = (facts, over) => judge(meme(facts, over), { max: 100 }).raw;
  const ref = s({ exitLiq: 30_000 });
  const worse = {
    'thin liquidity': { exitLiq: 6000 },
    'liquidity leaving': { exitLiq: 30_000, liqChg: -20 },
    'concentrated holders': { exitLiq: 30_000, top10: 28 },
    'one big wallet': { exitLiq: 30_000, maxHolder: 8 },
    'mint authority kept': { exitLiq: 30_000, mintRevoked: false },
    'liquidity locked for days': { exitLiq: 30_000, lpDays: 4 },
    'liquidity half locked': { exitLiq: 30_000, lpPct: 60 },
    'few different buyers': { exitLiq: 30_000, uniqueBuys: 0.1 },
    'mostly bot volume': { exitLiq: 30_000, organic: 0.05 },
    'sellers in charge': { exitLiq: 30_000, buyerShare: 0.35 },
    'a developer with rugs': { exitLiq: 30_000, devRugs: 2 },
    'a serial developer': { exitLiq: 30_000, devLaunches: 9 },
    'a bundled start': { exitLiq: 30_000, bundled: 7 },
    'born minutes ago': { exitLiq: 30_000, createdAt: NOW - 12 * MIN },
  };
  for (const [name, facts] of Object.entries(worse)) assert.ok(s(facts) < ref, `${name}: ${s(facts)} < ${ref}`);
  assert.ok(judge(meme({ exitLiq: 30_000 }), { max: 100, regime: { ...on, score: -40, level: 'off' } }).raw < ref, 'a falling market');
  assert.ok(s({ exitLiq: 30_000 }, { trend: { term: 'gem', boost: 8 } }) > ref, 'a world trend');
  assert.ok(s({ exitLiq: 150_000 }) > ref, 'more to exit into');
});

test('a lock that ends soon, liquidity draining or a developer who sold is high risk whatever the rest', () => {
  for (const [name, facts] of Object.entries({ unlock: { lpDays: 0.5 }, drain: { liqChg: -45 }, sold: { devSold: true }, sus: { sus: true }, thin: { exitLiq: 3000 } })) {
    const j = judge(meme(facts));
    assert.equal(j.verdict.key, 'risky', name);
    assert.equal(j.verdict.ar, 'عالية المخاطر');
    assert.ok(j.score < ENTER_MIN, `${name} ${j.score}`);
    assert.equal(j.risk.level, 'extreme');
    assert.equal(memePick({ ...meme(facts), judge: j }), null, 'never offered as a trade');
  }
  const failed = judge(meme({}, { screen: { level: 'avoid', warnings: [], ar: { hard_red_flags: ['فخ'], unknown_required: [] } } }));
  assert.equal(failed.verdict.key, 'risky');
  assert.ok(failed.score <= 20);
  assert.deepEqual(failed.verdict.why, ['فخ']);
  assert.deepEqual(redLines(F()), []);
});

test('a good coin away from its zone waits, and says for what', () => {
  for (const [stage, max] of [['wait', 54], ['zoneQuiet', 54], ['deep', 50], ['chasing', 45], ['unknown', 50]]) {
    const j = judge(meme({}, { plan: { ...PLAN, stage, stageText: 'نص', impulse: stage === 'unknown' ? null : PLAN.impulse } }));
    assert.ok(j.score <= max, `${stage} ${j.score}`);
    assert.equal(j.verdict.key, 'wait', stage);
    assert.equal(j.verdict.ar, 'غير مناسبة حالياً');
    assert.ok(j.verdict.why.length && j.limits.length, stage);
  }
  const back = judge(meme({}, { plan: { ...PLAN, stage: 'wait', stageText: 'نص' } }));
  assert.match(back.verdict.need, /0\.00095.*0\.00105/);
});

test('an unfinished screen or thin data can never be suitable', () => {
  const inc = judge(meme({ bundled: null }, { screen: { level: 'incomplete', warnings: [], ar: { unknown_required: ['المحافظ المجمّعة (Bundles) %'], hard_red_flags: [] } } }));
  assert.ok(inc.score < ENTER_MIN);
  assert.equal(inc.verdict.key, 'wait');
  assert.match(inc.verdict.why.join(' '), /الفحص ناقص/);
  // Knowing nothing but the price is not a score, it is a warning.
  const m = meme();
  m.facts = { curve: false, price: m.facts.price, mcap: m.facts.mcap, exitLiq: m.facts.exitLiq };
  const blind = judge(m);
  assert.equal(blind.verdict.key, 'risky');
  assert.match(blind.verdict.why[0], /البيانات قليلة/);
  // Dropping any one field never makes a clean coin score higher.
  const ref = judge(meme(), { max: 100 });
  for (const [k] of MEME_FIELDS) {
    const j = judge(meme({ [k]: null }), { max: 100 });
    assert.ok(j.raw <= ref.raw, `${k}: ${j.raw} vs ${ref.raw}`);
    assert.ok(j.confidence.pct <= ref.confidence.pct, k);
  }
});

test('old data lowers the confidence and with it the ceiling', () => {
  const m = meme();
  const later = NOW + 40 * MIN;
  const c = memeConfidence(m.facts, { now: later, chart: true, regime: { ...on, at: later } });
  assert.ok(c.stale.length >= 3);
  assert.ok(c.pct < memeConfidence(m.facts, { now: NOW, chart: true, regime: on }).pct);
});

test('the learned weights bend a factor within limits and never flip it', () => {
  assert.equal(weightOf({ flow: 9 }, 'flow'), 1.5);
  assert.equal(weightOf({ flow: 0.01 }, 'flow'), 0.5);
  for (const bad of [null, {}, { flow: 'x' }, { flow: -3 }, { flow: NaN }]) assert.equal(weightOf(bad, 'flow'), 1);
  const f = [{ key: 'flow', pts: 10 }, { key: 'dev', pts: -4 }];
  const t = tally(f, { weights: { flow: 1.2, dev: 0.5 } });
  assert.deepEqual(t.parts.map((p) => p.pts), [12, -2]);
  assert.equal(t.raw, SCORE_BASE + 10);
  assert.equal(tally(f, { caps: [{ key: 'x', cap: 20, text: 't' }, { key: 'y', cap: 90, text: 'u' }] }).score, 20);
  assert.deepEqual(tally(f, { caps: [{ key: 'x', cap: 20, text: 't' }, { key: 'y', cap: 90, text: 'u' }] }).limits.map((l) => l.key), ['x'], 'only a ceiling that binds is reported');
});

test('the recommendation is always one of three plain answers', () => {
  assert.deepEqual(Object.values(VERDICTS).map((v) => v.ar), ['مناسبة للدخول', 'غير مناسبة حالياً', 'عالية المخاطر']);
  const conf = (pct) => ({ pct, missing: [{ ar: 'أ' }, { ar: 'ب' }] });
  assert.equal(verdictOf({ score: 70, confidence: conf(90), good: ['سبب'] }).key, 'enter');
  assert.equal(verdictOf({ score: 70, confidence: conf(50), good: ['سبب'] }).key, 'wait');
  assert.equal(verdictOf({ score: 70, confidence: conf(30) }).key, 'risky');
  assert.equal(verdictOf({ score: 95, confidence: conf(90), red: [{ text: 'باع' }] }).key, 'risky');
  const near = verdictOf({ score: 50, confidence: conf(90) });
  assert.equal(near.key, 'wait');
  assert.match(near.need, /5 نقاط/);
  assert.match(verdictOf({ score: 54, confidence: conf(90) }).need, /نقطة وحدة/);
});

test('explosive potential is about fuel, apart from safety', () => {
  const calm = judge(meme()).explosive;
  const hot = judge(meme({ mcap: 90_000, vol_m5: 20_000, holderChg: 9 }, { trend: { term: 'gem', boost: 8 } })).explosive;
  assert.ok(hot.score > calm.score + 20, `${hot.score} vs ${calm.score}`);
  assert.equal(hot.level, 'high');
  assert.ok(hot.why.length >= 2);
  const spent = judge(meme({ mcap: 90_000, vol_m5: 20_000, chg_h1: 180, chg_h24: 900 })).explosive;
  assert.ok(spent.score < judge(meme({ mcap: 90_000, vol_m5: 20_000 })).explosive.score, 'part of the move is gone');
  assert.equal(explosiveLevel(65), 'high');
  assert.equal(explosiveLevel(39), 'low');
  assert.equal(finishExplosive([[500, 'x']]).score, 100);
});

// --- the market around the trade ------------------------------------------------------------

test('the market reads SOL first, then Bitcoin and the breadth, and never invents one', () => {
  const row = (coin, high, base, change24h) => ({ coin, trend: { high, base }, change24h });
  const up = marketRegime({ perps: [row('SOL', 1, 1, 5), row('BTC', 1, 1, 2), row('A', 1), row('B', 1), row('C', 1)], global: { chg24: 3 }, now: NOW });
  assert.equal(up.level, 'on');
  assert.ok(up.score > 70);
  const down = marketRegime({ perps: [row('SOL', -1, -1, -9), row('BTC', -1, -1, -5), row('A', -1), row('B', -1), row('C', -1)], now: NOW });
  assert.equal(down.level, 'off');
  assert.ok(down.score < -70);
  assert.match(down.parts[0].text, /SOL هابط/);
  assert.equal(marketRegime({ perps: [row('SOL', 0, 0, 0)], now: NOW }).level, 'neutral');
  assert.equal(marketRegime({ now: NOW }), null, 'nothing read, nothing said');
  const greedy = marketRegime({ perps: [row('SOL', 1, 1, 1)], fng: { value: 90 }, now: NOW });
  assert.ok(greedy.parts.some((p) => p.key === 'mood' && p.pts < 0), 'extreme greed is a warning');
  assert.ok(regimeSpotPts(down) <= -6 && regimeSpotPts(up) <= 5 && regimeSpotPts(null) === 0);
  assert.equal(regimePerpPts(down, 'short', 'DOGE'), 3);
  assert.equal(regimePerpPts(down, 'long', 'DOGE'), -4);
  assert.equal(regimePerpPts(down, 'long', 'BTC'), 0, 'judged by its own trend');
});

// --- a launch's first minutes ------------------------------------------------------------------

function traced(prices, last = {}) {
  const l = { mint: 'L' };
  prices.forEach((p, i) => {
    l.market = { priceUsd: p, buysM5: 40, sellsM5: 20, volM5: 5000, mcapUsd: 40_000, at: NOW, ...(i === prices.length - 1 ? last : {}) };
    noteTrace(l, NOW + i * 30_000);
  });
  return l;
}

test('the first minutes tell a green candle from a pullback buyers came back to', () => {
  assert.equal(traceShape(traced([1, 2])).stage, 'unknown', 'two readings are no shape');
  assert.equal(traceShape(traced([1, 1.4, 2, 2.8, 3.4])).stage, 'chasing');
  const zone = traceShape(traced([1, 3, 4, 2.2, 1.9, 2.1]));
  assert.equal(zone.stage, 'zone');
  assert.ok(Math.abs(zone.offHighPct - 47.5) < 1e-9);
  assert.equal(traceShape(traced([1, 3, 4, 2.4, 2.1], { buysM5: 10, sellsM5: 30 })).stage, 'zoneQuiet');
  assert.equal(traceShape(traced([1, 3, 4, 2, 1])).stage, 'broken');
  assert.equal(traceShape(traced([1, 1.05, 1.02, 1.08])).stage, 'base');
  assert.equal(traceShape(traced([1, 2, 3, 2.4])).stage, 'wait');
  const lv = traceLevels(traceShape(traced([1, 3, 4, 3.6])));
  assert.ok(Math.abs(lv.lo - 1.6) < 1e-9 && Math.abs(lv.hi - 2.4) < 1e-9, '40-60% under the high');
  assert.equal(lv.entry, 2);
  assert.ok(Math.abs(lv.stop - 1.4) < 1e-9);
  assert.equal(traceLevels(null, NaN), null);
});

test('readings closer than a quarter minute are skipped and old ones do not pile up', () => {
  const l = { mint: 'L', market: { priceUsd: 1, buysM5: 1, sellsM5: 1 } };
  noteTrace(l, NOW);
  noteTrace(l, NOW + 5000);
  assert.equal(l.trace.pts.length, 1);
  for (let k = 1; k < 200; k++) { l.market.priceUsd = k === 50 ? 9 : 1; noteTrace(l, NOW + k * 30_000); }
  assert.ok(l.trace.pts.length <= 80);
  assert.equal(l.trace.hi.p, 9, 'the high is kept after its point is gone');
});

const LAUNCH = (over = {}) => ({
  ...traced([1, 3, 4, 2.2, 1.9, 2.1]), mint: 'L1', symbol: 'GOOD', verdict: 'promising', stage: 'early', score: 90, createdAt: NOW - 6 * MIN, flags: [], migrated: false,
  metaStatus: 'ok', meta: { twitter: 'https://x.com/a', telegram: 'https://t.me/abcd', website: 'https://a.b' }, devBuyTokens: 20e6, seen: 'created', creatorCount: 1, cloneCount: 0,
  forensics: { devSold: false, bundlePct: 1, sniperPct: 2, top10Pct: 12, devBoughtPct: 2, partial: false, bundlePartial: false, sniperPartial: false, checkedAt: NOW }, ...over,
});

test('a launch is suitable only when every check passed and the price came back with buyers', () => {
  const p = launchPick(LAUNCH(), NOW + 3 * MIN, { regime: on });
  assert.equal(p.verdict.key, 'enter', JSON.stringify(p.limits));
  assert.ok(p.score >= ENTER_MIN && p.score <= PICK_CAP.launch);
  assert.ok(p.confidence.pct >= 90);
  assert.ok(p.levels.stop < p.levels.entry);
  const partial = launchPick(LAUNCH({ forensics: { ...LAUNCH().forensics, partial: true, bundlePartial: true, sniperPartial: true, devSold: null, top10Pct: NaN } }), NOW + 3 * MIN, { regime: on });
  assert.ok(partial.score < ENTER_MIN, 'unknown is not a pass');
  assert.equal(partial.verdict.key, 'wait');
  assert.match(partial.verdict.why.join(' '), /الفحص مش كامل/);
  const flying = launchPick({ ...LAUNCH(), ...traced([1, 1.4, 2, 2.8, 3.4]), mint: 'L1' }, NOW + 3 * MIN, { regime: on });
  assert.ok(flying.score <= 45);
  assert.match(flying.verdict.need, /40-60%/);
  const early = launchPick(LAUNCH({ trace: null }), NOW, { regime: on });
  assert.ok(early.score < ENTER_MIN, 'too few prices to see a shape');
  const conf = launchConfidence(LAUNCH({ forensics: null, metaStatus: 'pending', trace: null }), { now: NOW });
  assert.ok(conf.pct < 55 && conf.missing.some((x) => x.key === 'bundle'));
});

test('a launch whose developer sold is high risk', () => {
  const l = LAUNCH({ forensics: { ...LAUNCH().forensics, devSold: true } });
  const j = judgeLaunch(l, [{ key: 'radar', label: 'x', pts: 60 }], { now: NOW, regime: on });
  assert.equal(j.verdict.key, 'risky');
  assert.ok(j.score <= 20);
});

test('what the radar warns about is not bought off: the launch waits, and says why', () => {
  const at = NOW + 3 * MIN;
  const radar = (over) => { const l = LAUNCH(over); return launchPick({ ...l, ...scoreLaunch(l, { now: at }) }, at, { regime: on }); };
  assert.equal(radar({}).verdict.key, 'enter');
  const cases = {
    'a famous ticker': [{ symbol: 'WIF' }, /رمز عملة معروفة/],
    'a tweet instead of an account': [{ meta: { twitter: 'https://x.com/a/status/12345', telegram: 'https://t.me/abcd', website: 'https://a.b' } }, /رابط تويتر لتغريدة/],
    'a second coin today': [{ creatorCount: 2 }, /عملة ثانية اليوم/],
    'a bundled first block': [{ forensics: { ...LAUNCH().forensics, bundlePct: 6 } }, /شراء مجمّع/],
  };
  for (const [name, [over, said]] of Object.entries(cases)) {
    const p = radar(over);
    assert.equal(p.verdict.key, 'wait', name);
    assert.ok(p.score < ENTER_MIN && p.raw >= ENTER_MIN, `${name}: only the ceiling holds it (${p.raw} to ${p.score})`);
    assert.match(p.verdict.why[0], said, name);
    assert.ok(!p.verdict.why.slice(1).some((x) => /الرادار/.test(x)), 'and it is not said twice');
  }
  const flags = [{ level: 'warn', text: 'طلعت 110% بخمس دقايق: لا تطارد', about: 'price' }, { level: 'warn', text: 'مثلها نادراً ما بيتخرج', about: 'record' }];
  assert.equal(launchPick(LAUNCH({ flags }), at, { regime: on }).verdict.key, 'enter');
  const chased = LAUNCH();
  chased.market.chgM5 = 140;
  assert.equal(scoreLaunch(chased, { now: at }).flags.find((x) => x.level === 'warn').about, 'price');
});

test('a young coin with a famous ticker is taken for a copy, the old original is not', () => {
  const copy = judge(meme({}, { symbol: '$WIF' }));
  assert.equal(copy.verdict.key, 'wait');
  assert.ok(copy.score < ENTER_MIN);
  assert.match(copy.verdict.why[0], /غالباً نسخة/);
  assert.equal(judge(meme({ createdAt: NOW - 400 * DAY }, { symbol: 'WIF' })).verdict.key, 'enter', 'old enough to be the original');
  assert.ok(!judge(meme({ mcap: 300e6 }, { symbol: 'WIF' })).limits.some((x) => x.key === 'copycat'), 'too big to be a copy');
  assert.equal(judge(meme({}, { symbol: 'WIFE' })).verdict.key, 'enter', 'only the exact ticker');
});

// --- leverage ------------------------------------------------------------------------------------

const perp = (over = {}) => ({
  coin: 'SOL', quality: 'strong', atrPct: 1.2, adx: 32,
  signal: { status: 'valid', side: 'long', strategy: 'squeeze_breakout', moveR: 0.05 },
  plan: { side: 'long', entry: 100, stop: 98, target: 105, targets: [102, 105, 108], rrNet: 2.4, maxLeverage: 20, safeLeverage: 13, leverage: 13, stopPct: 2 },
  evals: { squeeze_breakout: { all: { n: 128, expectancyR: 0.2 }, oos: { n: 20, expectancyR: 0.25 } } },
  trend: { high: 1, mid: 1 }, crowd: { side: 'short', level: 'high' }, ...over,
});

test('a leverage signal is suitable while it is fresh, and says so when it is not', () => {
  const p = perpPick(perp(), { now: NOW, scanAt: NOW - 2 * MIN });
  assert.equal(p.verdict.key, 'enter');
  assert.equal(p.confidence.level, 'high');
  assert.equal(p.risk.level, 'medium');
  const old = perpPick(perp(), { now: NOW, scanAt: NOW - 50 * MIN });
  assert.ok(old.score < ENTER_MIN);
  assert.equal(old.verdict.key, 'wait');
  assert.match(old.verdict.why[0], /50 دقيقة/);
  const dup = perpPick(perp({ cluster: { pick: 'BTC' } }), { now: NOW, scanAt: NOW });
  assert.ok(dup.score < ENTER_MIN);
  assert.match(dup.verdict.need, /BTC/);
  const lost = perpPick(perp({ evals: { squeeze_breakout: { all: { n: 128, expectancyR: 0.2 }, oos: { n: 12, expectancyR: -0.1 } } } }), { now: NOW, scanAt: NOW });
  assert.ok(lost.score < ENTER_MIN, 'it lost money where it was not fitted');
  const thin = perpPick(perp({ plan: { ...perp().plan, rrNet: 0.7 } }), { now: NOW, scanAt: NOW });
  assert.ok(thin.score <= 50);
  const few = perpPick(perp({ evals: { squeeze_breakout: { all: { n: 6, expectancyR: 0.5 }, oos: { n: 1, expectancyR: 1 } } } }), { now: NOW, scanAt: NOW });
  assert.ok(few.confidence.pct < p.confidence.pct);
  assert.ok(few.score < ENTER_MIN, `six trades prove little: ${few.score}, ${few.confidence.pct}%`);
  assert.ok(perpExplosive(perp(), 'long', 'squeeze_breakout').score > perpExplosive(perp({ crowd: { side: 'long', level: 'high' }, atrPct: 0.4 }), 'long', 'trend_pullback').score);
});

test('the leverage table says what each step makes and loses on the margin, and marks one', () => {
  const t = leverageTable({ entry: 100, stop: 98, target: 105, side: 'long', maxLeverage: 50, feePct: 0.095, fundingHourly: 0.0000125 });
  const by = Object.fromEntries(t.rows.map((r) => [r.lev, r]));
  assert.ok(Math.abs(by[10].stopRoe + 21.9) < 1e-9, '2% and 0.19% fees at 10x');
  assert.ok(Math.abs(by[10].targetRoe - 48.1) < 1e-9);
  assert.ok(by[10].fund8hRoe > 0, 'a long pays positive funding');
  assert.equal(by[40].stopRoe, -87.6);
  assert.equal(t.rows.filter((r) => r.pick).length, 1);
  assert.equal(t.pick, 20, '4.04% to liquidation is twice the 2% stop');
  const wide = leverageTable({ entry: 100, stop: 97, side: 'long', maxLeverage: 50 });
  assert.equal(wide.pick, 10);
  assert.equal(wide.rows[0].targetRoe, null, 'no target given');
  assert.equal(leverageTable({ entry: 100, stop: 70, side: 'long', maxLeverage: 50 }).pick, null, 'none is safe for a 30% stop');
});

// --- the whole chain on the mock ---------------------------------------------------------------------

test('a scan judges every coin, charts the ones worth it and keeps failures last', async () => {
  clearCache();
  const r = await scanMemes({ ctx: { regime: on } });
  assert.ok(r.rows.length >= 4);
  assert.ok(r.rows.every((m) => m.judge && m.facts && Number.isFinite(m.rank)));
  assert.ok(r.rows.every((m) => m.judge.score <= 50), 'no chart yet: no coin may look like a trade');
  const n = await chartRows(r.rows, {}, { limit: 3 });
  assert.equal(n, 3);
  judgeRows(r.rows, { regime: on });
  sortRows(r.rows);
  const M = globalThis.MOCK_MINTS;
  const by = Object.fromEntries(r.rows.map((x) => [x.mint, x]));
  assert.equal(by[M.pass].plan.stage, 'zone');
  assert.ok(by[M.pass].judge.score > 50);
  assert.equal(by[M.pass].facts.buyers.src, 'geckoterminal');
  assert.equal(by[M.rug].judge.verdict.key, 'risky');
  assert.equal(by[M.rug].facts.mintRevoked.v, false);
  assert.ok(by[M.wash].judge.parts.find((p) => p.key === 'flow').pts <= -10, 'washed volume');
  const picks = buildPicks({ memes: r.rows, now: Date.now(), regime: on });
  assert.ok(picks.picks.every((p) => p.verdict && p.confidence && p.explosive));
  assert.ok(!picks.picks.some((p) => p.mint === M.rug));
});

test('with the safety sources down nothing is recommended, and the scan still answers', async () => {
  clearCache();
  setFetch(globalThis.createMockFetch({ failHosts: ['api.rugcheck.xyz', 'trench.bot', 'api.geckoterminal.com', 'lite-api.jup.ag', 'api.jup.ag'] }));
  try {
    const r = await scanMemes({ ctx: { regime: on } });
    assert.ok(r.rows.length > 0);
    assert.ok(r.failedFeeds >= 2);
    for (const m of r.rows) {
      assert.notEqual(m.judge.verdict.key, 'enter', m.symbol);
      assert.ok(m.judge.confidence.missing.length >= 4);
    }
  } finally {
    clearCache();
    setFetch(globalThis.createMockFetch());
  }
});

test('the stop sits under the failed retracement and the first target is the last high', () => {
  const c = Array.from({ length: 120 }, (_, i) => {
    const p = i < 40 ? 1 : i < 60 ? 1 + ((i - 40) / 20) * 2 : 3 - ((i - 60) / 60) * 1.15;
    return { t: i * 3e5, o: p, h: p * 1.004, l: p * 0.996, c: p, v: 100 };
  });
  const p = memePlan({ price: 1.86, candles: c, pair: { priceChange: { h1: 1 } }, screenLevel: 'passed' });
  assert.equal(p.stage, 'zone');
  const r786 = p.impulse.high - 0.786 * (p.impulse.high - p.impulse.low);
  assert.ok(p.stop < r786 && p.stop > r786 * 0.97, `${p.stop} just under ${r786}`);
  assert.ok(p.slPct >= 15 && p.slPct <= 30);
  assert.equal(p.targets[0].px, p.impulse.high);
  assert.match(p.stopWhy, /78\.6/);
  assert.deepEqual(p.ladder.map((x) => x.x), [2, 4, 6], 'the ladder is untouched');
});

test('the bundle is read apart from the snipers, with what it still holds', async () => {
  const good = globalThis.MOCK_LAUNCHES.find((x) => x.key === 'good');
  const all = await launchForensics(good.mint, { dev: good.dev, curve: good.curve });
  assert.equal(all.bundlePartial, false);
  assert.equal(all.sniperPartial, false);
  assert.ok(Math.abs(all.bundleNowPct - all.bundlePct / 2) < 1e-9, 'half of it has been sold');
  // The node has no copy of the sniper's transaction: the bundle is still known.
  const base = globalThis.createMockFetch();
  setFetch(async (url, init) => {
    const b = init?.body ? JSON.parse(init.body) : null;
    if (b?.method === 'getTransaction' && b.params[0] === 'good-s1') return new Response(JSON.stringify({ jsonrpc: '2.0', id: b.id, result: null }), { status: 200 });
    return base(url, init);
  });
  try {
    const part = await launchForensics(good.mint, { dev: good.dev, curve: good.curve, retryMs: 1 });
    assert.equal(part.partial, true);
    assert.equal(part.bundlePartial, false);
    assert.equal(part.sniperPartial, true);
    assert.equal(part.bundlePct, all.bundlePct);
  } finally {
    setFetch(globalThis.createMockFetch());
  }
});

test('a graduated coin is read through its bonding curve, not its own endless history', async () => {
  const good = globalThis.MOCK_LAUNCHES.find((x) => x.key === 'good');
  const curve = await pumpCurve(good.mint);
  assert.match(curve, /^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  assert.equal(await pumpCurve('So11111111111111111111111111111111111111112'), '', 'only pump.fun coins have one');
  const asked = [];
  const base = globalThis.createMockFetch();
  setFetch(async (url, init) => {
    const b = init?.body ? JSON.parse(init.body) : null;
    if (b?.method === 'getSignaturesForAddress') {
      asked.push(b.params[0]);
      return base(url, { ...init, body: JSON.stringify({ ...b, params: [good.mint, b.params[1]] }) });
    }
    return base(url, init);
  });
  try {
    const h = await firstBlock(good.mint);
    assert.deepEqual(asked, [curve]);
    assert.ok(Math.abs(h.bundlePct - 2.5) < 1e-9 && !h.error, `${h.bundlePct}`);
    assert.ok(Math.abs(h.bundleNowPct - 1.25) < 1e-9, 'half of it is still held');
    assert.equal(h.partial, false);
  } finally {
    setFetch(globalThis.createMockFetch());
  }
});

test('a coin the chain has nothing on is said so, not called too old to read', async () => {
  clearCache();
  const r = await firstBlock(globalThis.MOCK_MINTS.pass);
  assert.equal(r.tooMany, undefined);
  assert.match(r.error, /ما لقينا عمليات/);
});
