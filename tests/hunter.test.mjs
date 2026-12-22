// The hunter round: leverage table, spot paper trades, the launch learner,
// world trends and the ranked picks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './mock-api.js';
import { setFetch, relaxLimits } from '../docs/js/data/http.js';
import { setSocketFactory } from '../docs/js/data/pumpportal.js';
import * as R from '../docs/js/engines/radar.js';
import { createRadar } from '../docs/js/engines/radarLive.js';
import { leverageTable, leverageStatus, LEVERAGE_STEPS } from '../docs/js/engines/leverage.js';
import { openSpot, stepSpot, closeSpot, spotStats, spotEquity, SPOT } from '../docs/js/engines/spotPaper.js';
import { createLearner, launchFeatures, LEARN } from '../docs/js/engines/launchLearn.js';
import * as N from '../docs/js/engines/narratives.js';
import { buildPicks, perpPick, launchPick, memePick, comparePicks, PICK_CAP } from '../docs/js/engines/picks.js';

relaxLimits();
setFetch(globalThis.createMockFetch());
const NOW = 1_800_000_000_000;
const MIN = 60_000;
const HOUR = 3600_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≈ ${b}`);

// --- leverage ---------------------------------------------------------------------

test('the leverage table says where 5x to 40x would be liquidated against the stop', () => {
  const t = leverageTable({ entry: 100, stop: 98, side: 'long', maxLeverage: 50, accountUsd: 1000, riskPct: 1 });
  assert.deepEqual(t.rows.map((r) => r.lev), LEVERAGE_STEPS);
  near(t.stopPct, 2);
  const byLev = Object.fromEntries(t.rows.map((r) => [r.lev, r]));
  near(byLev[20].liq, 95 / 0.99, 1e-9);
  assert.equal(byLev[5].status, 'safe');
  assert.equal(byLev[20].status, 'safe', '4.04% to liquidation against a 2% stop');
  assert.equal(byLev[40].status, 'liq-first', '1.5% to liquidation: the stop is never reached');
  // The size comes from the risk: the loss at the stop is the same at every leverage.
  for (const r of t.rows) near(r.riskUsd, 10, 1e-6);
  assert.ok(byLev[5].margin > byLev[20].margin, 'more leverage, less margin');
  near(byLev[5].notional, byLev[20].notional, 1e-6);
  assert.equal(t.safeMax, 25, 'liquidation 1.5x further than the stop');

  const tight = leverageTable({ entry: 100, stop: 97, side: 'long', maxLeverage: 50 });
  assert.equal(tight.rows.find((r) => r.lev === 20).status, 'tight', '4.04% against a 3% stop');

  const capped = leverageTable({ entry: 100, stop: 98, side: 'long', maxLeverage: 25 });
  assert.equal(capped.rows.find((r) => r.lev === 40).status, 'unavailable');

  const short = leverageTable({ entry: 100, stop: 102, side: 'short', maxLeverage: 50 });
  assert.ok(short.rows.every((r) => r.status === 'unavailable' || r.liq > 100));
  assert.equal(short.rows.find((r) => r.lev === 40).status, 'liq-first');
});

test('the leverage table refuses a plan it cannot price', () => {
  assert.equal(leverageTable({ entry: 100, stop: 101, side: 'long', maxLeverage: 50 }), null, 'stop above a long entry');
  assert.equal(leverageTable({ entry: 100, stop: 99, side: 'up', maxLeverage: 50 }), null);
  assert.equal(leverageTable({ entry: 100, stop: 99, side: 'long', maxLeverage: 0 }), null);
  assert.equal(leverageTable({ entry: 0, stop: 99, side: 'long', maxLeverage: 50 }), null);
  assert.equal(leverageStatus(1, 2), 'liq-first');
  assert.equal(leverageStatus(2, 2), 'liq-first', 'liquidation at the stop is not a stop');
  assert.equal(leverageStatus(2.9, 2), 'tight');
  assert.equal(leverageStatus(3, 2), 'safe');
});

// --- spot paper trades -------------------------------------------------------------

test('a spot paper trade takes half at 2x, trails the rest and pays its costs', () => {
  let t = openSpot({ kind: 'launch', mint: 'M1', symbol: 'AAA', price: 1, at: NOW });
  assert.equal(t.stopPct, 35);
  near(t.stop, 0.65);
  t = stepSpot(t, 1.5, NOW + MIN);
  assert.equal(t.half, false);
  t = stepSpot(t, 2.2, NOW + 2 * MIN);
  assert.equal(t.half, true);
  near(t.takePx, 2);
  near(t.stop, 2.2 * 0.6, 1e-9);
  t = stepSpot(t, 3, NOW + 3 * MIN);
  near(t.stop, 1.8, 1e-9);
  t = stepSpot(t, 1.7, NOW + 4 * MIN);
  assert.equal(t.status, 'closed');
  assert.equal(t.exitReason, 'trail');
  near(t.exitPx, 1.7, 1e-12);
  near(t.mult, (0.5 * 2 + 0.5 * 1.7) * 0.97, 1e-9);
  near(t.pnlPct, 79.45, 1e-9);
});

test('a stop is filled at the price seen, not at the stop', () => {
  let t = openSpot({ kind: 'launch', mint: 'M2', price: 1, at: NOW });
  t = stepSpot(t, 0.5, NOW + MIN);
  assert.equal(t.exitReason, 'stop');
  near(t.pnlPct, (0.5 * 0.97 - 1) * 100, 1e-9);
  assert.ok(t.r < -1, 'a gap through the stop loses more than 1R');
  // A trail before the first take can still close in profit.
  let u = openSpot({ kind: 'meme', mint: 'M3', price: 1, at: NOW, stopPct: 25 });
  u = stepSpot(u, 1.9, NOW + MIN);
  near(u.stop, 1.14, 1e-9);
  u = stepSpot(u, 1.1, NOW + 2 * MIN);
  assert.equal(u.exitReason, 'trail');
  assert.ok(u.pnlPct > 0);
});

test('a spot paper trade ends on time, even without a price', () => {
  let t = openSpot({ kind: 'launch', mint: 'M4', price: 1, at: NOW });
  t = stepSpot(t, 1.2, NOW + 23 * HOUR);
  assert.equal(t.status, 'open');
  const timed = stepSpot(t, 1.1, NOW + 24 * HOUR);
  assert.equal(timed.exitReason, 'time');
  const stale = stepSpot(t, NaN, NOW + 25 * HOUR);
  assert.equal(stale.status, 'closed');
  assert.equal(stale.stale, true);
  near(stale.exitPx, 1.2);
  assert.equal(stepSpot(t, NaN, NOW + 2 * HOUR), t, 'no price, not expired: unchanged');
  const meme = openSpot({ kind: 'meme', mint: 'M5', price: 1, at: NOW });
  assert.equal(stepSpot(meme, 1, NOW + 48 * HOUR).status, 'open', 'a meme gets 72 h');
  assert.equal(openSpot({ mint: 'X', price: 0, at: NOW }), null);
  assert.equal(openSpot({ price: 1, at: NOW }), null);
  assert.equal(SPOT.maxHours.meme, 72);
});

test('after the first take the rest can no longer lose, whatever the trail', () => {
  const trail = SPOT.trailPct;
  SPOT.trailPct = 60;
  try {
    let t = openSpot({ kind: 'launch', mint: 'M6', price: 1, at: NOW });
    t = stepSpot(t, 2, NOW + MIN);
    assert.equal(t.half, true);
    near(t.stop, 1, 1e-12);
  } finally {
    SPOT.trailPct = trail;
  }
});

test('spot statistics count wins, 2x hits and the running result', () => {
  const a = closeSpot(openSpot({ kind: 'launch', mint: 'A', price: 1, at: NOW }), 3, NOW + 2 * HOUR, 'trail');
  const b = closeSpot(openSpot({ kind: 'meme', mint: 'B', price: 1, at: NOW }), 0.7, NOW + HOUR, 'stop');
  const c = { ...openSpot({ kind: 'meme', mint: 'C', price: 1, at: NOW }), half: true, takePx: 2 };
  const cc = closeSpot(c, 1, NOW + 3 * HOUR, 'trail');
  const open = openSpot({ kind: 'meme', mint: 'D', price: 1, at: NOW });
  const s = spotStats([a, b, cc, open]);
  assert.equal(s.n, 3);
  assert.equal(s.open, 1);
  assert.equal(s.wins, 2);
  assert.equal(s.hit2x, 1);
  assert.equal(s.byKind.launch.n, 1);
  assert.equal(s.byKind.meme.n, 2);
  const eq = spotEquity([a, b, cc, open]);
  assert.deepEqual(eq.map((p) => p.t), [NOW + HOUR, NOW + 2 * HOUR, NOW + 3 * HOUR]);
  near(eq.at(-1).v, a.pnlPct + b.pnlPct + cc.pnlPct, 1e-9);
});

// --- the launch learner --------------------------------------------------------------

function launch(over = {}) {
  return {
    mint: `m${Math.random().toString(36).slice(2, 10)}`,
    name: 'Good Cat', symbol: 'GCAT', seen: 'created', createdAt: NOW, creatorCount: 1, cloneCount: 0,
    devBuyTokens: 30e6, metaStatus: 'ok', meta: { twitter: 'https://x.com/gcat', telegram: 'https://t.me/gcat', website: '', description: 'a cat' },
    early: 'ok', migrated: false,
    ...over,
  };
}

test('a launch is described by plain features', () => {
  const f = launchFeatures(launch({ createdAt: Date.UTC(2027, 0, 1, 14) }));
  assert.deepEqual(f, { links: '2', tw: 'profile', dev: '0.5-5', serial: '1', clone: 'no', famous: 'no', early: 'ok', desc: '1-60', hour: 'h12', trend: 'no' });
  const g = launchFeatures(launch({ metaStatus: 'failed', meta: null, devBuyTokens: NaN, creatorCount: 3, cloneCount: 2, symbol: 'PEPE', early: undefined, trend: { term: 'x' } }));
  assert.equal(g.links, 'unknown');
  assert.equal(g.tw, 'unknown');
  assert.equal(g.dev, 'unknown');
  assert.equal(g.serial, '3+');
  assert.equal(g.clone, 'yes');
  assert.equal(g.famous, 'yes');
  assert.equal(g.early, 'none');
  assert.equal(g.trend, 'yes');
  assert.equal(launchFeatures(launch({ meta: { twitter: 'https://x.com/elon/status/123' } })).tw, 'tweet');
  assert.equal(launchFeatures(launch({ devBuyTokens: 250e6 })).dev, '20+');
});

test('the learner registers launches only in their first twenty minutes', () => {
  const lr = createLearner();
  assert.equal(lr.register(launch(), NOW + 60_000), false, 'too young: links not known yet');
  const l = launch();
  assert.equal(lr.register(l, NOW + 2 * MIN), true);
  assert.equal(lr.register(l, NOW + 3 * MIN), false, 'once');
  assert.equal(lr.register(launch(), NOW + 25 * MIN), false, 'seen late: would bias toward winners');
  assert.equal(lr.register(launch({ seen: 'migrated' }), NOW + 2 * MIN), false, 'a stub is not a launch seen from its start');
  assert.equal(lr.graduate(l.mint), true);
  assert.equal(lr.graduate(l.mint), false);
  assert.equal(lr.expire(NOW + 23 * HOUR), 0);
  assert.equal(lr.expire(NOW + 24 * HOUR), 1);
  const s = lr.summary();
  assert.equal(s.labelled, 1);
  assert.equal(s.graduated, 1);
  assert.equal(s.pending, 0);
  assert.equal(s.ready, false);
});

function trained(opts = {}) {
  const lr = createLearner(null, { readyN: 40, readyPos: 4, minPerValue: 10, prior: 10, ...opts });
  let i = 0;
  // Launches with a profile link graduate one time in three; without links one in thirty.
  for (let k = 0; k < 30; k++) {
    const l = launch({ mint: `p${i++}` });
    lr.register(l, NOW + 2 * MIN);
    if (k % 3 === 0) lr.graduate(l.mint);
  }
  for (let k = 0; k < 30; k++) {
    const l = launch({ mint: `n${i++}`, meta: { twitter: '', telegram: '', website: '', description: '' } });
    lr.register(l, NOW + 2 * MIN);
    if (k === 0) lr.graduate(l.mint);
  }
  lr.expire(NOW + 25 * HOUR);
  return lr;
}

test('the learner moves a score only once it has enough labelled launches', () => {
  const early = createLearner(null, { readyN: 40, readyPos: 4 });
  assert.deepEqual(early.adjust(launchFeatures(launch())), { delta: 0, ready: false });
  const lr = trained();
  assert.equal(lr.ready(), true);
  near(lr.baseRate(), 11 / 60, 1e-9);
  const good = lr.adjust(launchFeatures(launch()));
  assert.ok(good.delta > 0, `with links: ${good.delta}`);
  assert.ok(good.delta <= LEARN.maxPoints);
  assert.match(good.text, /التعلّم الذاتي/);
  const bad = lr.adjust(launchFeatures(launch({ meta: { twitter: '', telegram: '', website: '', description: '' } })));
  assert.ok(bad.delta < 0, `without links: ${bad.delta}`);
  const s = lr.summary();
  assert.ok(s.best.length && s.best[0].lift > 1);
  assert.ok(s.worst.length && s.worst[0].lift < 1);
});

test('the learner forgets slowly and survives a restart', () => {
  const lr = trained({ halfLifeMs: 24 * HOUR });
  const before = lr.summary().weighted;
  // One more label a day later: every old count is halved first.
  const l = launch({ mint: 'late', createdAt: NOW + 25 * HOUR });
  assert.equal(lr.register(l, NOW + 25 * HOUR + 2 * MIN), true);
  lr.expire(NOW + 49 * HOUR + 2 * MIN);
  const after = lr.toJSON().base.n;
  near(after, before * 0.5 + 1, 0.05);
  const again = createLearner(JSON.parse(JSON.stringify(lr.toJSON())), { readyN: 40, readyPos: 4, minPerValue: 10, prior: 10, halfLifeMs: 24 * HOUR });
  assert.deepEqual(again.summary(), lr.summary());
  const capped = createLearner(null, { keepPending: 3 });
  for (let k = 0; k < 5; k++) capped.register(launch({ mint: `c${k}`, createdAt: NOW + k }), NOW + 2 * MIN + k);
  assert.equal(capped.summary().pending, 3);
});

// --- world trends ---------------------------------------------------------------------

const TRENDS_XML = `<?xml version="1.0"?><rss xmlns:ht="https://trends.google.com/trending/rss"><channel>
<item><title>Quantum Ferret</title><ht:approx_traffic>50K+</ht:approx_traffic><pubDate>Mon, 21 Dec 2026 10:00:00 +0000</pubDate>
<ht:news_item><ht:news_item_title><![CDATA[Ferret &amp; friends go viral]]></ht:news_item_title><ht:news_item_url>https://news.example/ferret</ht:news_item_url></ht:news_item></item>
<item><title>bad link</title><ht:approx_traffic>1,000+</ht:approx_traffic><ht:news_item><ht:news_item_title>x</ht:news_item_title><ht:news_item_url>javascript:alert(1)</ht:news_item_url></ht:news_item></item>
</channel></rss>`;

const NEWS_XML = `<rss><channel>
<item><title>Glorbo Launches Moon Rocket - The Daily</title><link>https://news.google.com/a</link><pubDate>Mon, 21 Dec 2026 09:00:00 GMT</pubDate><source url="https://daily.example">The Daily</source></item>
<item><title>Markets update &#8211; stocks &lt;flat&gt;</title><link>https://news.google.com/b</link><source url="https://x">X</source></item>
</channel></rss>`;

test('trend feeds are parsed loosely and links stay https', () => {
  const rss = N.parseRss(TRENDS_XML);
  assert.equal(rss.length, 2);
  assert.equal(rss[0].traffic, 50_000);
  assert.equal(rss[0].news[0].title, 'Ferret & friends go viral');
  assert.equal(N.parseTraffic('1,000+'), 1000);
  assert.equal(N.parseTraffic('2M+'), 2e6);
  const gt = N.itemsFromGoogleTrends(TRENDS_XML, NOW);
  assert.equal(gt[0].src, 'gtrends');
  assert.equal(gt[0].url, 'https://news.example/ferret');
  assert.equal(gt[1].url, '', 'javascript: is not a link');
  const gn = N.itemsFromGoogleNews(NEWS_XML, NOW);
  assert.equal(gn[0].title, 'Glorbo Launches Moon Rocket', 'publisher suffix removed');
  assert.equal(gn[1].title, 'Markets update – stocks <flat>');
  assert.equal(N.parseRss('<item><title><![CDATA[<b>Bold</b> move]]></title></item>')[0].title, 'Bold move', 'markup inside a title is dropped');
  const rd = N.itemsFromReddit({ data: { children: [{ data: { title: 'Glorbo is real', permalink: '/r/x/1', ups: 999, created_utc: 1 } }, { data: { title: 'nsfw', over_18: true } }] } }, NOW);
  assert.equal(rd.length, 1);
  assert.equal(rd[0].url, 'https://www.reddit.com/r/x/1');
  const hn = N.itemsFromHN({ hits: [{ title: 'Show HN: Glorbo', objectID: '42', points: 10 }] }, NOW);
  assert.equal(hn[0].url, 'https://news.ycombinator.com/item?id=42');
  const wk = N.itemsFromWiki({ mostread: { articles: [{ titles: { normalized: 'Main Page' } }, { titles: { normalized: 'Glorbo Island' }, views: 1e5 }] } }, NOW);
  assert.deepEqual(wk.map((w) => w.title), ['Glorbo Island']);
  assert.equal(N.itemsFromCoinGecko({ coins: [{ item: { id: 'zap', name: 'Zap' } }] }, NOW)[0].src, 'coingecko');
  assert.equal(N.itemsFromDexMetas([{ name: 'AI', slug: 'ai' }], NOW)[0].url, 'https://dexscreener.com/metas/ai');
});

test('a headline is cut into words and two-word phrases without filler', () => {
  const t = N.termsOf('Glorbo Launches the Moon Rocket after news');
  assert.ok(t.includes('glorbo'));
  assert.ok(t.includes('glorbo launches'));
  assert.ok(t.includes('moon rocket'));
  assert.ok(!t.includes('the'));
  assert.ok(!t.includes('after'));
  assert.ok(!t.includes('news'));
});

const it = (src, title, w = 2, extra = {}) => ({ src, title, url: 'https://e/x', at: NOW, w, ...extra });

test('a phrase is hot when several sources carry it and it is above its usual level', () => {
  let st = N.emptyTrends();
  const daily = [it('gnews', 'Senate passes budget'), it('reddit', 'Senate budget talks')];
  for (let k = 0; k < 400; k++) st = N.updateTrends(st, daily, NOW + k * 10 * MIN);
  const t = NOW + 400 * 10 * MIN;
  st = N.updateTrends(st, [...daily, it('gnews', 'Glorbo stuns world'), it('reddit', 'Glorbo memes everywhere'), it('hn', 'Glorbo explained')], t);
  const hot = N.hotTerms(st, t);
  const terms = hot.map((h) => h.term);
  assert.ok(terms.includes('glorbo'), terms.join(','));
  assert.ok(!terms.includes('senate'), 'in the feeds every day: not new');
  assert.equal(hot.find((h) => h.term === 'glorbo').fresh, true);
  assert.equal(N.warm(st), true);
  // Google Trends lists what people search now: hot on its own.
  const g = N.updateTrends(N.emptyTrends(), N.itemsFromGoogleTrends(TRENDS_XML, NOW), NOW);
  assert.ok(N.hotTerms(g, NOW).some((h) => h.term === 'quantum ferret'));
  assert.equal(N.warm(g), false, 'one tick is no baseline');
});

// Two hours of quiet ticks set each word's usual level; news can rise after that.
function warmedUp() {
  let st = N.emptyTrends();
  for (let k = N.TREND.warmTicks; k > 0; k--) st = N.updateTrends(st, [it('gnews', 'Quiet harbor report')], NOW - k * 10 * MIN);
  return st;
}

test('everyday words and first names never stand alone as a trend', () => {
  assert.deepEqual(N.termsOf('Killing of Ben in Pedro series launch'), []);
  const t = N.termsOf('SpaceX launch delayed again');
  assert.ok(t.includes('spacex') && t.includes('spacex launch'), t.join(','));
  assert.ok(!t.includes('launch'));
  assert.ok(N.termsOf('Charlie Kirk speaks').includes('charlie kirk'), 'a full name stays');
  assert.ok(!N.termsOf('Charlie Kirk speaks').includes('charlie'));
  assert.equal(N.phraseOf('Rio Ave F.C. vs Benfica standings'), '', 'too long');
  assert.equal(N.phraseOf('Benfica vs Porto'), '', 'a fixture is not a trend');
  assert.equal(N.phraseOf('Squid Game (season 3)'), 'squid game');
  assert.equal(N.phraseOf('Killing of Charlie Kirk'), 'killing of charlie kirk');
  assert.equal(N.phraseOf('weather'), '', 'one everyday word');
  assert.equal(N.phraseOf('chill guy'), 'chill guy', 'a short search trend stays whole');
  assert.equal(N.phraseOf('one two three four five'), '');
});

test('before the usual levels are known only the trend feeds are hot', () => {
  const items = [it('gnews', 'Glorbo stuns world'), it('reddit', 'Glorbo memes everywhere'), it('gtrends', 'zork festival', 3, { phrase: true })];
  const cold = N.updateTrends(N.emptyTrends(), items, NOW);
  const terms = N.hotTerms(cold, NOW).map((h) => h.term);
  assert.ok(terms.includes('zork festival'), terms.join(','));
  assert.ok(!terms.includes('glorbo'), 'news alone proves nothing on the first tick');
  const warm = N.updateTrends(warmedUp(), items, NOW);
  assert.ok(N.hotTerms(warm, NOW).some((h) => h.term === 'glorbo'));
  // The full list keeps the words a coin is named with, even inside a hotter phrase.
  assert.ok(N.hotTerms(cold, NOW, { dedupe: false }).some((h) => h.term === 'zork'));
  assert.ok(!N.hotTerms(cold, NOW).some((h) => h.term === 'zork'));
});

test('a hotter two-word phrase hides its single words', () => {
  let st = warmedUp();
  st = N.updateTrends(st, [it('gnews', 'Pope Leo visits Mars', 3), it('reddit', 'Pope Leo on Mars', 3), it('wiki', 'Pope Leo', 3, { phrase: true })], NOW);
  const terms = N.hotTerms(st, NOW).map((h) => h.term);
  assert.ok(terms.includes('pope leo'));
  assert.ok(!terms.includes('pope'));
});

test('a launch named after a hot phrase gets a boost, less once many ride it', () => {
  let st = warmedUp();
  st = N.updateTrends(st, [it('gnews', 'Glorbo stuns world'), it('reddit', 'Glorbo memes everywhere'), it('coingecko', 'Zapcoin', 2, { phrase: true })], NOW);
  const hot = N.hotTerms(st, NOW);
  assert.equal(hot.find((h) => h.term === 'zapcoin').crypto, true);
  const m = N.matchLaunch({ mint: 'a', name: 'Glorbo', symbol: 'GLORBO' }, hot, [], NOW);
  assert.equal(m.term, 'glorbo');
  assert.equal(m.strength, 'strong');
  assert.equal(m.boost, 8);
  assert.match(m.sourceAr, /أخبار جوجل/);
  const word = N.matchLaunch({ mint: 'b', name: 'Baby Glorbo Inu', symbol: 'BGI' }, hot, [], NOW);
  assert.equal(word.strength, 'word');
  assert.equal(word.boost, 5);
  const recent = Array.from({ length: 5 }, (_, k) => N.launchKey({ mint: `r${k}`, name: `Glorbo ${k}`, symbol: `G${k}` }, NOW - MIN));
  assert.equal(N.matchLaunch({ mint: 'c', name: 'Glorbo', symbol: 'GLORBO' }, hot, recent, NOW).boost, 4, 'five coins already: half the boost');
  assert.equal(N.matchLaunch({ mint: 'd', name: 'Zapcoin', symbol: 'ZAPCOIN' }, hot, [], NOW), null, 'a trending coin is not a trend to copy');
  assert.equal(N.nameMatch(N.launchKey({ name: 'Moon Coin', symbol: 'COIN' }, NOW), { term: 'coin', key: 'coin' }), null);
  const pre = N.prelaunch(hot, recent, NOW);
  assert.equal(pre.find((p) => p.term === 'glorbo').launches, 5);
  assert.ok(!pre.some((p) => p.crypto));
});

// --- the score hooks and the radar hooks ------------------------------------------------

test('a trend and the learned record move a launch score within their limits', () => {
  const base = { mint: 'x', name: 'Glorbo', symbol: 'GLORBO', seen: 'created', createdAt: NOW, creatorCount: 1, cloneCount: 0, metaStatus: 'pending' };
  const s0 = R.scoreLaunch(base, { now: NOW }).score;
  const withTrend = R.scoreLaunch({ ...base, trend: { term: 'glorbo', boost: 20, sourceAr: 'أخبار جوجل' } }, { now: NOW });
  assert.equal(withTrend.score, s0 + 8, 'boost capped at 8');
  assert.ok(withTrend.flags.some((f) => f.text.includes('ترند عالمي')));
  const learnedUp = R.scoreLaunch({ ...base, learned: { delta: 40, text: 'التعلّم الذاتي: أكتر' } }, { now: NOW });
  assert.equal(learnedUp.score, s0 + 12);
  const learnedDown = R.scoreLaunch({ ...base, learned: { delta: -5, text: 'التعلّم الذاتي: أقل' } }, { now: NOW });
  assert.equal(learnedDown.score, s0 - 5);
  assert.ok(learnedDown.flags.some((f) => f.level === 'warn' && f.text.includes('أقل')));
  assert.equal(R.scoreLaunch({ ...base, learned: { delta: 5 } }, { now: NOW }).score, s0, 'no text, no change');
});

test('the radar tells the server about each launch and graduation', async () => {
  setSocketFactory((url) => new globalThis.MockWebSocket(url));
  const seen = [];
  const graduated = [];
  const radar = createRadar({
    getSettings: () => ({ radarAlerts: false }),
    onLaunch: (l) => { seen.push(l.mint); l.trend = { term: 'mock', boost: 6, sourceAr: 'أخبار جوجل' }; },
    onMigrate: (l) => graduated.push(l.mint),
    throttleMs: 5,
  });
  radar.start();
  try {
    await sleep(500);
    const L = globalThis.MOCK_LAUNCHES;
    assert.equal(seen.length, L.length);
    assert.equal(graduated.length, 1);
    const l = radar.get(seen[0]);
    assert.ok(l.flags.some((f) => f.text.includes('ترند عالمي')), 'the first score already has the trend');
    l.trend = null;
    const again = radar.rescore(l.mint);
    assert.ok(!again.flags.some((f) => f.text.includes('ترند عالمي')));
    assert.equal(radar.rescore('nope'), null);
  } finally {
    radar.stop();
  }
});

// --- picks ----------------------------------------------------------------------------

function perpResult(over = {}) {
  return {
    coin: 'SOL',
    quality: 'strong',
    signal: { status: 'valid', side: 'long', strategy: 'trend', moveR: 0.1 },
    plan: { entry: 100, stop: 98, target: 105, rrNet: 2.4, maxLeverage: 20, safeLeverage: 13, leverage: 13, stopPct: 2 },
    evals: { trend: { all: { n: 128, expectancyR: 0.2 }, oos: { n: 20, expectancyR: 0.25 } } },
    trend: { high: 1 },
    crowd: { side: 'short' },
    ...over,
  };
}

test('a leverage pick is scored from its backtest, its plan and the paper results', () => {
  const p = perpPick(perpResult(), { paperByStrategy: { trend: { n: 12, expectancyR: 0.3 } } });
  const by = Object.fromEntries(p.parts.map((x) => [x.key, x.pts]));
  assert.equal(by.quality, 40);
  assert.equal(by.oos, 10);
  assert.equal(by.sample, 8);
  assert.equal(by.rr, 7);
  assert.equal(by.trend, 5);
  assert.equal(by.crowd, 4);
  assert.equal(by.late, -0.6);
  assert.equal(by.paper, 6);
  assert.equal(p.score, 79);
  assert.equal(p.lev.rows.length, 4);
  assert.equal(p.lev.rows.find((r) => r.lev === 40).status, 'unavailable', 'this market stops at 20x');
  assert.notEqual(p.lev.rows.find((r) => r.lev === 20).status, 'unavailable', 'its own maximum is available');
  assert.equal(perpPick(perpResult({ quality: 'weak' })), null);
  assert.equal(perpPick(perpResult({ signal: { status: 'missed', side: 'long', strategy: 'trend' } })), null);
  const clustered = perpPick(perpResult({ cluster: { pick: 'BTC' } }));
  assert.equal(clustered.parts.find((x) => x.key === 'cluster').pts, -10);
  assert.ok(perpPick(perpResult({ evals: {} })).score <= PICK_CAP.perp);
});

test('launch and meme picks are capped below a tested leverage trade', () => {
  const items = Array(8).fill({ ok: true });
  const l = {
    mint: 'L1', symbol: 'GOOD', verdict: 'promising', stage: 'fresh', score: 95, createdAt: NOW - 2 * MIN, flags: [], migrated: false,
    metaStatus: 'ok', meta: { twitter: 'https://x.com/a', telegram: '', website: '' }, devBuyTokens: 20e6, seen: 'created', creatorCount: 1, cloneCount: 0,
    forensics: { devSold: false, bundlePct: 0, sniperPct: 0, top10Pct: 10, devBoughtPct: 2 },
  };
  assert.equal(R.checklist(l).every((c) => c.ok === true), items.every((c) => c.ok), 'every item known and passed');
  const lp = launchPick(l, NOW);
  assert.equal(lp.parts.find((x) => x.key === 'check').pts, 15);
  assert.ok(lp.score <= PICK_CAP.launch);
  assert.equal(launchPick({ ...l, verdict: 'danger' }, NOW), null);
  assert.equal(launchPick({ ...l, createdAt: NOW - 40 * MIN }, NOW), null, 'older than half an hour');
  assert.equal(launchPick({ ...l, migrated: true }, NOW), null);
  const m = { mint: 'M', symbol: 'MEME', screen: { level: 'passed' }, score: 90, plan: { stage: 'zone', stageText: 'داخل منطقة الدخول' }, liq: 150_000, socials: [{}], txH24: { buys: 4000, sells: 2000 }, ageMin: 3 * 1440 };
  const mp = memePick(m);
  assert.equal(mp.score, Math.min(PICK_CAP.meme, 25 + 18 + 20 + 5 + 3 + 5 + 5));
  assert.equal(memePick({ ...m, plan: null }).parts.find((x) => x.key === 'stage').pts, -5, 'no chart, no entry zone');
  assert.equal(memePick({ ...m, screen: { level: 'avoid' } }), null);
  assert.equal(memePick({ ...m, plan: { stage: 'broken' } }), null);
});

test('the picks are ranked and the best one says why it beats the next', () => {
  const r = buildPicks({
    perps: [perpResult(), perpResult({ coin: 'ETH', quality: 'medium', crowd: { side: 'long' } })],
    memes: [{ mint: 'M', symbol: 'MEME', screen: { level: 'caution' }, score: 50, plan: { stage: 'wait' }, liq: 5000 }],
    now: NOW,
  });
  assert.deepEqual(r.picks.map((p) => p.title), ['SOL', 'ETH', 'MEME']);
  assert.equal(r.best.title, 'SOL');
  const why = comparePicks(r.picks[0], r.picks[1]);
  assert.ok(why.some((x) => x.includes('قوية')), why.join(' | '));
  assert.ok(why.at(-1).includes('الفرق'));
  const cross = comparePicks(r.picks[1], r.picks[2]);
  assert.ok(cross.some((x) => x.includes('سجل مجرّب')));
  assert.deepEqual(comparePicks(r.best, null), []);
});
