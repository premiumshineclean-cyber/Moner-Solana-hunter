// What the screens say for every kind of server the app may meet: a full one,
// one from before the judgements existed, a newborn one with no results, and
// one whose texts are hostile. And the small pieces the screens are drawn with.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './mock-api.js';
import { createHunter } from '../monitor/hunter.mjs';

const mem = new Map();
globalThis.localStorage ??= { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
globalThis.document ??= { visibilityState: 'visible', addEventListener() {}, getElementById() { return null; }, querySelectorAll() { return []; } };

const { server, forgetServer } = await import('../docs/js/data/server.js');
const { migrateSettings } = await import('../docs/js/store.js');
const { verdictKey, ENTER_MIN } = await import('../docs/js/engines/score.js');
const { render: live } = await import('../docs/js/views/live.js');
const { render: trends } = await import('../docs/js/views/trends.js');
const { render: hunt } = await import('../docs/js/views/hunt.js');
const { renderSources } = await import('../docs/js/views/more.js');
const { highGap } = await import('../docs/js/views/meme.js');
const { verdictStrip, ring } = await import('../docs/js/ui/judge.js');
const { runLine, rateBars, weightBars, RATE_MIN } = await import('../docs/js/ui/stats.js');

const full = async () => (await globalThis.createMockFetch()('https://w.up.railway.app/api/v1/snapshot')).json();
const SCREENS = { live, trends, hunt, sources: renderSources };
function draw(snap) {
  Object.assign(server, { snap, at: Date.now(), error: '' });
  try {
    return Object.fromEntries(Object.entries(SCREENS).map(([name, render]) => [name, String(render())]));
  } finally {
    forgetServer();
  }
}
// A missing reading printed as if it were one.
const HOLE = /undefined|NaN|Infinity|\[object|>null/;
const whole = (screens) => { for (const [name, out] of Object.entries(screens)) assert.doesNotMatch(out, HOLE, name); };

test('a full server fills every screen', async () => {
  const s = draw(await full());
  whole(s);
  for (const part of [/هل الدرجة صادقة؟/, /class="rates"/, /class="weights"/, /class="run /, /البوت شغّال/]) assert.match(s.live, part);
  for (const part of [/Dancing Raccoon/, /ساخن؟/, /إطلاق قريب؟/, /قديش واثقين؟/, /هل توقعاتنا بتصيب؟/]) assert.match(s.trends, part);
  assert.match(s.hunt, /class="ring /);
});

test('a server from before the judgements still shows what it knows', async () => {
  const snap = await full();
  const drop = (o, ...keys) => { for (const k of keys) delete o[k]; };
  drop(snap, 'outcomes', 'quality', 'market', 'bundles');
  drop(snap.server, 'telegram');
  drop(snap.trends, 'early', 'match');
  drop(snap.paper.perps, 'horizons', 'equity');
  drop(snap.paper.spot, 'equity');
  drop(snap.paper.spot.stats, 'byTier', 'horizons', 'avgUpPct', 'avgDownPct');
  for (const t of [...snap.paper.spot.open, ...snap.paper.spot.closed]) drop(t, 'tier', 'upPct', 'downPct', 'marks', 'score');
  for (const t of [...snap.paper.perps.open, ...snap.paper.perps.recent]) drop(t, 'mfeR', 'maeR', 'marks', 'score', 'verdict');
  for (const p of snap.picks.list) drop(p, 'verdict', 'confidence', 'limits', 'risk', 'explosive', 'levels', 'odds', 'raw');
  const s = draw(snap);
  whole(s);
  assert.match(s.live, /نسخة السيرفر أقدم من التطبيق/);
  assert.match(s.live, /SPOT1/);
  assert.doesNotMatch(s.live, /هل الدرجة صادقة/);
  assert.match(s.trends, /ترند بلا عملة لسا/);
  assert.match(s.hunt, /BTC/);
});

test('a newborn server says there are no results yet, not a table of dashes', () => {
  const newborn = createHunter({ radar: null, dir: null, feeds: [], log: { warn() {} } }).snapshot();
  const s = draw(JSON.parse(JSON.stringify(newborn)));
  whole(s);
  assert.match(s.live, /لسا بكير على النتائج/);
  assert.equal(s.live.match(/لسا ما تسكّرت ولا صفقة/g)?.length, 2, 'once for coins, once for leverage');
  assert.doesNotMatch(s.live, /class="tbl sum"|class="tiles"/);
  assert.match(s.trends, /ما في إشارة مبكرة قوية هلق/);
});

test('texts from outside are shown as text, never as markup', async () => {
  const EVIL = '"\'><img src=x onerror=alert(1)>';
  // First only what people read, then every string, the ones the code switches on too.
  const READ = new Set(['name', 'term', 'title', 'label', 'text', 'ar', 'kindAr', 'symbol', 'sym', 'why', 'need', 'holds', 'error', 'sourceAr', 'whyAr', 'strategyName', 'stageText', 'version', 'tickers', 'compare', 'reason', 'url']);
  const poison = (x, all, key = '') => (Array.isArray(x) ? x.map((v) => poison(v, all, key))
    : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, poison(v, all, k)]))
      : typeof x === 'string' && (all || READ.has(key)) ? `${x}${EVIL}` : x);
  for (const all of [false, true]) {
    for (const [name, out] of Object.entries(draw(poison(await full(), all)))) assert.doesNotMatch(out, /<img src=x|"'>/, `${name}, ${all ? 'every string' : 'texts'}`);
  }
  const snap = await full();
  snap.trends.hot[0].sample.url = 'javascript:alert(1)';
  assert.doesNotMatch(draw(snap).trends, /javascript:/);
});

test('a reason ends with one full stop, whether or not it brought its own', () => {
  const say = (why) => String(verdictStrip({ score: 40, verdict: { key: 'wait', why } }));
  assert.match(say(['السعر فوق المنطقة.', 'السيولة قليلة']), />السعر فوق المنطقة\. السيولة قليلة\.</);
  assert.match(say(['بدها وقت']), />بدها وقت\.</);
});

test('the ring says its score, its recommendation and how sure the data is', () => {
  assert.match(String(ring({ score: 61.4, verdict: { key: 'enter' }, confidence: { pct: 84.6 } })), /aria-label="التقييم 61 من 100، مناسبة للدخول، والثقة بالبيانات 85%"/);
  const bare = String(ring({ score: 'x' }));
  assert.match(bare, /التقييم 0 من 100/);
  assert.doesNotMatch(bare, HOLE);
  assert.doesNotMatch(bare, /الثقة/);
});

test('a recommendation the app does not know falls back to the score', () => {
  assert.equal(verdictKey({ score: ENTER_MIN }), 'enter');
  assert.equal(verdictKey({ score: ENTER_MIN - 1 }), 'wait');
  assert.equal(verdictKey({ score: 90, verdict: { key: 'risky' } }), 'risky');
  for (const key of ['buy now', 'constructor', '__proto__', 7]) assert.equal(verdictKey({ score: 10, verdict: { key } }), 'wait', String(key));
});

test('a rate from too few results is counted, not drawn', () => {
  const few = String(rateBars([{ name: 'قليلة', pct: 80, n: RATE_MIN - 1 }], { mark: 30 }));
  assert.doesNotMatch(few, /<i style|<b style|80%/);
  assert.match(few, /—/);
  const some = String(rateBars([{ name: 'كفاية', pct: 41, n: 62 }, { name: 'قليلة', pct: 80, n: 2 }], { mark: 22 }));
  assert.equal(some.match(/<i style/g).length, 1);
  assert.match(some, /41%/);
  assert.doesNotMatch(some, /80%/);
});

test('a weight grows to its own side of the middle', () => {
  const bar = (w) => String(weightBars([{ name: 'عامل', w }]));
  assert.match(bar(1.5), /class="up" style="inline-size:50\.0%"[\s\S]*×1\.50[\s\S]*زاد/);
  assert.match(bar(0.5), /class="down" style="inline-size:50\.0%"[\s\S]*×0\.50[\s\S]*نقص/);
  assert.match(bar(1.05), /inline-size:5\.0%/);
});

test('a running total needs two results, and says where it ended', () => {
  assert.equal(String(runLine([{ t: 1, v: 5 }], { title: 'x' })), '');
  const line = String(runLine([{ t: 1, v: -9 }, { t: 2, v: 40 }, { t: 3, v: 12 }, { t: 4, v: null }], { title: 'المجموع', unit: '%' }));
  assert.match(line, /class="run up"/);
  assert.match(line, /من -9\.0% إلى \+12%، أعلاها \+40% وأدناها -9\.0%/);
  assert.doesNotMatch(line, HOLE);
});

test('the price is under its local high or past it, never a negative distance', () => {
  assert.equal(highGap(46.4), 'السعر تحتها 46%');
  assert.equal(highGap(-194), 'السعر فوقها 194%');
});

test('a look nobody offers follows the phone', () => {
  assert.equal(migrateSettings({ theme: 'neon' }).theme, 'auto');
  assert.equal(migrateSettings({ theme: 'light' }).theme, 'light');
  assert.equal(migrateSettings(null).theme, 'auto');
});
