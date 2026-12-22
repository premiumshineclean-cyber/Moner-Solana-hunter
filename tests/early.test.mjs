// Early signals: the noise filter, what kind of story it is, how hot, the
// forecast of a launch and how it is checked against what really launched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as N from '../docs/js/engines/narratives.js';
import * as E from '../docs/js/engines/early.js';
import { createHunter } from '../monitor/hunter.mjs';

const MIN = 60_000;
const HOUR = 3600_000;
const T0 = 1_800_000_000_000;
const it = (src, title, extra = {}) => ({ src, title, url: 'https://e/x', at: T0, w: 2, ...extra });
const key = (name, symbol = name, at = T0) => N.launchKey({ mint: `m-${name}`, name, symbol }, at);

// Trends that have seen `ticks` quiet readings before T0.
function quiet(ticks = N.TREND.warmTicks) {
  let st = N.emptyTrends();
  for (let k = ticks; k > 0; k--) st = N.updateTrends(st, [it('gnews', 'Senate passes budget')], T0 - k * 10 * MIN);
  return st;
}

test('searches for a fact, places, teams and shops are not stories', () => {
  for (const q of ['lakers vs celtics', 'powerball winning numbers', 'wordle hints', 'weather tomorrow', 'tesla stock', 'Manchester United', 'New York', 'chiefs game',
    'costco hours', 'flu symptoms', 'christmas', 'NYT Connections', 'nfl standings', 'Detroit Lions', 'winter solstice 2026']) assert.equal(N.phraseOf(q), '', q);
  for (const q of ['Moo Deng', 'italian brainrot', 'dubai chocolate', 'nihilist penguin', 'jet2 holiday']) assert.equal(N.phraseOf(q), q.toLowerCase(), q);
  assert.deepEqual([...N.itemTerms(it('gtrends', 'golden ferret vs badger', { phrase: true }))], [], 'nor are the words of a fixture');
});

test('social feeds are parsed loosely and links stay https', () => {
  const b = N.itemsFromBluesky({ trends: [{ topic: 'x', displayName: 'Glorbo Dance', link: '/profile/a/feed/1', postCount: 9999, status: 'hot', startedAt: new Date(T0).toISOString() }, { link: 1 }] }, T0);
  assert.equal(b.length, 1);
  assert.equal(b[0].url, 'https://bsky.app/profile/a/feed/1');
  assert.ok(b[0].phrase && b[0].w > 2.9);
  const m = N.itemsFromMastodon([{ name: 'GlorboDance', url: 'http://plain', history: [{ accounts: '400' }] }, null], T0);
  assert.equal(m[0].title, 'Glorbo Dance');
  assert.equal(m[0].url, '');
  const k = N.itemsFromKym('<rss><item><title>What Is &quot;Glorbo&quot;? The Meme Explained</title><link>https://k/1</link></item><item><title>Weekly gallery</title></item></rss>', T0);
  assert.equal(k[0].title, 'Glorbo');
  assert.equal(k[0].phrase, true);
  assert.equal(k[1].phrase, undefined, 'a headline that names nothing is read as a headline');
});

test('the growth of a search is measured from one reading to the next', () => {
  const xml = (n) => `<item><title>golden ferret</title><ht:approx_traffic>${n}</ht:approx_traffic></item>`;
  let st = quiet();
  st = N.updateTrends(st, N.itemsFromGoogleTrends(xml('2K+'), T0, 'US'), T0);
  const t1 = T0 + 2 * HOUR;
  st = N.updateTrends(st, [...N.itemsFromGoogleTrends(xml('50K+'), t1, 'US'), ...N.itemsFromGoogleTrends(xml('5K+'), t1, 'GB')], t1);
  const s = E.searchOf({ term: 'golden ferret', alias: ['golden ferret'] }, st);
  assert.deepEqual([s.now, s.growth, s.sinceMs, s.geo], [50000, 25, 2 * HOUR, ['US', 'GB']]);
  st = N.updateTrends(st, [it('gnews', 'Something else')], t1 + 10 * MIN);
  assert.equal(E.searchOf({ term: 'golden ferret', alias: ['golden ferret'] }, st), null, 'gone from the list: no claim about now');
});

test('a death or a disaster wins over every other kind, a fixture is sport', () => {
  assert.equal(E.kindOf('golden ferret', ['Golden ferret goes viral']), 'animal', 'its own words come first');
  assert.equal(E.kindOf('golden blurb', ['Golden Blurb goes viral']), 'culture');
  assert.equal(E.kindOf('golden blurb', ['Golden Blurb the hippo spotted at the zoo']), 'animal');
  assert.equal(E.kindOf('golden ferret', ['Golden Ferret dies aged 9', 'Fans mourn Golden Ferret']), 'tragedy');
  assert.equal(E.kindOf('zork arena', ['Zork Arena shooting: two killed']), 'tragedy');
  assert.equal(E.kindOf('luka zork', ['Zork scores winning goal in final match']), 'sports');
  assert.equal(E.kindOf('emma zork', ['Emma Zork speaks out']), 'person');
  assert.equal(E.memeability({ kind: 'tragedy', term: 'x', sources: [] }), 0);
  const m = (kind, term = 'glorbo', sources = ['gnews']) => E.memeability({ kind, term, sources });
  assert.ok(m('animal') > m('person') && m('person') > m('screen') && m('screen') > m('finance'));
  assert.ok(m('other', 'glorbo', ['bsky']) > m('other'), 'talked about on social feeds');
  assert.ok(m('other') > m('other', 'an extremely long story name'));
});

test('a story is shown as the headline writes it, with the tickers it suggests', () => {
  assert.equal(E.displayName('moo deng', ['Why “Moo Deng” is everywhere']), 'Moo Deng');
  assert.equal(E.displayName('moo deng', ['nothing here']), 'moo deng');
  assert.deepEqual(E.tickersOf('moo deng'), ['MOODENG', 'DENG']);
  assert.deepEqual(E.tickersOf('glorbo'), ['GLORBO']);
});

test('words of one story are joined, two stories stay apart', () => {
  const hot = [{ term: 'golden ferret', sources: ['gtrends'], first: 5, heat: 9 }, { term: 'ferret', sources: ['reddit'], first: 3, heat: 4 }, { term: 'zoo escape', sources: ['gnews'], first: 4, heat: 6 }, { term: 'quantum chip', sources: ['hn'], first: 1, heat: 3 }];
  const items = [it('gnews', 'Golden Ferret in zoo escape'), it('hn', 'Golden ferret and the zoo escape'), it('hn', 'Quantum chip shipped')];
  const t = E.clusterTopics(hot, items);
  assert.deepEqual(t.map((x) => x.term), ['golden ferret', 'quantum chip']);
  assert.deepEqual(t[0].alias, ['golden ferret', 'ferret', 'zoo escape']);
  assert.deepEqual([t[0].first, t[0].sources.length], [3, 3]);
  assert.ok(t[0].titles[0].includes('Ferret') || t[0].titles[0].includes('ferret'));
});

test('running text tells a name from an ordinary word', () => {
  assert.equal(N.wordCase('Bridge struck overnight by missiles', 'overnight'), -1);
  assert.equal(N.wordCase('A tiny hippo named Glorbo wins the internet', 'glorbo'), 1);
  assert.equal(N.wordCase('Stocks Fall Overnight As Traders Panic', 'overnight'), 0, 'every word has a capital: no telling');
  assert.equal(N.wordCase('overnight oats recipe', 'overnight'), 0, 'a search typed in small letters');
  assert.equal(N.wordCase('Grommet prices climb', 'grommet'), 0, 'the first word always has a capital');
  assert.equal(N.wordCase('It is over. Grommet makers celebrate', 'grommet'), 0, 'so has the first of a sentence');
  assert.equal(N.wordCase('', 'x'), 0);
});

// What the live server read on 22 December 2026, when it called "overnight" a
// strong signal and showed one angry coach as four stories.
const LIVE = [
  it('bsky', 'Kerch Bridge Overnight Attack', { phrase: true, headline: 'Ukrainian FP-5 Flamingo cruise missiles reportedly struck the bridge, leaving its arch deformed.' }),
  it('bsky', 'Mike Vrabel\'s Sideline Anger at Refs', { phrase: true, headline: 'Patriots coach Mike Vrabel fumes over officiating calls as a mascot lurks behind him.' }),
  it('bsky', 'Model Access', { phrase: true, headline: 'OpenAI\'s new Voyager program gives firms like Shopify and Epic Games access to unreleased models.' }),
  it('bsky', 'Export Vote', { phrase: true, headline: 'House votes on bill to restrict AI semiconductor exports to China, with Nvidia sales in focus' }),
  it('bsky', 'Pangram AI Writing Detector', { phrase: true, headline: 'Users argue over using Pangram\'s AI text checks in fandom, publishing, and classrooms.' }),
  it('bsky', 'Tiny Glorbo Hippo Wins Over the Internet', { phrase: true, headline: 'A tiny hippo named Glorbo wins hearts at the zoo.' }),
  it('gnews', 'Stocks slip overnight as traders weigh export rules'), it('hn', 'Fast access to a grommet database, written overnight'),
  it('gnews', 'Factory recalls every grommet it sold'), it('masto', 'Why does a grommet squeak'), it('reddit', 'My grommet collection'),
  it('gnews', 'Regulators now look into Zanthor over fees'), it('hn', 'Running Zanthor on a laptop'), it('reddit', 'I tried Zanthor for a month'),
  it('gnews', 'Keepers find a capybara asleep in a bakery'), it('hn', 'Counting every capybara with a drone'), it('reddit', 'This capybara loves oranges'),
];
const liveBoard = () => {
  const st = N.updateTrends(quiet(), LIVE, T0);
  const hot = N.hotTerms(st, T0, { limit: 120 });
  return { hot, board: E.earlySignals({ hot, items: LIVE, state: st, now: T0, forecaster: E.createForecaster(), listening: true }) };
};

test('an ordinary word is never a story, nor the name of one', () => {
  const { hot, board } = liveBoard();
  const terms = board.list.map((x) => x.term);
  for (const w of ['overnight', 'access', 'export', 'detector', 'refs', 'grommet', 'model access', 'export vote']) assert.ok(!terms.includes(w), `${w} in ${terms.join(', ')}`);
  assert.ok(terms.includes('zanthor'), 'a name three places write with a capital stays');
  assert.ok(terms.includes('capybara'), 'and so does the animal, though it is an ordinary word');
  assert.ok(terms.includes('pangram ai writing detector'), 'the whole name, not one word of it');
  assert.ok(board.dropped.thin >= 1);
  const grommet = hot.find((h) => h.term === 'grommet');
  assert.equal(grommet.plain && E.isPlain(grommet), true, 'three sources write it small: no list of words was needed');
  assert.equal(E.isPlain(hot.find((h) => h.term === 'capybara')), false);
  assert.equal(E.isPlain(hot.find((h) => h.term === 'zanthor')), false);
  assert.ok(!N.itemTerms(it('bsky', 'Strong Reaction', { phrase: true })).has('strong reaction'), 'two everyday words are no story');
  assert.ok(N.itemTerms(it('kym', 'Strong Reaction', { phrase: true })).has('strong reaction'), 'unless a list of memes says so');
  // A word a trend list names by itself is a story, however it is written elsewhere.
  const st = N.updateTrends(quiet(), [...LIVE, it('bsky', 'Grommet', { phrase: true })], T0);
  assert.equal(N.hotTerms(st, T0, { limit: 120 }).find((h) => h.term === 'grommet').plain, false);
});

test('one headline is one story, with the name its list gave it', () => {
  const { board } = liveBoard();
  const hippo = board.list.filter((x) => x.alias.some((a) => a.includes('glorbo')));
  assert.equal(hippo.length, 1, board.list.map((x) => x.term).join(', '));
  assert.equal(hippo[0].name, 'Tiny Glorbo Hippo Wins Over the Internet');
  assert.equal(hippo[0].kind, 'animal');
});

test('missiles are war and an angry coach is sport, whatever stands beside them', () => {
  const { board } = liveBoard();
  assert.ok(!board.list.some((x) => /kerch|vrabel|sideline/.test(x.term)), board.list.map((x) => x.term).join(', '));
  assert.ok(board.dropped.tragedy >= 1 && board.dropped.sports >= 1, JSON.stringify(board.dropped));
});

test('one word of a longer name counts only as the coin\'s whole name', () => {
  const alias = ['golden ferret', 'golden', 'ferret'];
  assert.equal(E.namedAfter(key('Baby Golden Ferret', 'BGF'), alias), true);
  assert.equal(E.namedAfter(key('Ferret', 'FRT'), alias), true);
  assert.equal(E.namedAfter(key('Golden Bank Reserve', 'GBR'), alias), false);
  assert.equal(E.namedAfter(key('Something', 'SMTH'), alias), false);
});

test('heat grows with the rise and the sources, and a cooling story says so', () => {
  const st = quiet();
  const t = (over) => ({ term: 'glorbo', alias: ['glorbo'], rise: 8, heat: 12, sources: ['gnews', 'bsky', 'hn'], first: T0 - HOUR, ...over });
  const strong = E.heatOf(t(), st, T0);
  assert.ok(strong.score > E.heatOf(t({ rise: 2 }), st, T0).score);
  assert.ok(strong.score > E.heatOf(t({ sources: ['gnews'] }), st, T0).score);
  assert.ok(strong.score > E.heatOf(t({ first: T0 - 30 * HOUR }), st, T0).score);
  const climbing = { ...st, hist: { glorbo: [2, 3, 5, 9, 12, 14].map((w, i) => [i, w]) } };
  const cooling = { ...st, hist: { glorbo: [14, 12, 12, 10, 4, 3].map((w, i) => [i, w]) } };
  assert.equal(E.heatOf(t(), climbing, T0).dir, 'up');
  assert.equal(E.heatOf(t(), cooling, T0).dir, 'down');
  assert.ok(E.heatOf(t(), cooling, T0).score < strong.score);
  assert.ok(E.heatOf(t({ rise: 99, heat: 99, sources: ['a', 'b', 'c', 'd', 'e'] }), N.updateTrends(N.emptyTrends(), [it('hn', 'x')], T0), T0).score <= 60, 'before the usual levels are known');
});

const topic = (term, q = 0.7) => ({ term, alias: [term], q, kind: 'animal' });

test('a forecast is checked a day later against the coins that launched', () => {
  const f = E.createForecaster();
  assert.equal(f.note(topic('golden ferret'), T0), true);
  assert.equal(f.note(topic('golden ferret'), T0 + HOUR), false, 'one a day for a story');
  f.note(topic('silent badger'), T0);
  for (let t = T0; t <= T0 + 24 * HOUR; t += MIN) {
    if (t === T0 + 3 * HOUR) { f.launch(key('Golden Ferret', 'GF', t), t); f.launch(key('Golden Ferret 2', 'GF2', t), t); }
    f.step(t, true);
  }
  const s = f.summary();
  assert.deepEqual([s.n, s.open, s.hit, s.medianLagMs], [2, 0, 1, 3 * HOUR]);
  const top = s.bands[3];
  assert.deepEqual([top.n, top.hits], [2, 1]);
  const p = f.predict(0.7);
  assert.equal(p.n, 2);
  assert.ok(p.h1 < p.h6 && p.h6 <= p.h24, 'the chance grows with time');
});

test('a day the launch stream was not heard proves nothing', () => {
  const f = E.createForecaster();
  f.note(topic('silent badger'), T0);
  for (let t = T0; t <= T0 + 25 * HOUR; t += MIN) f.step(t, t < T0 + 10 * HOUR);
  assert.deepEqual([f.summary().n, f.summary().open], [0, 0], 'dropped, not called wrong');
  // A stop of several hours is not counted as listening either.
  const g = E.createForecaster();
  g.note(topic('silent badger'), T0);
  g.step(T0, true);
  g.step(T0 + 24 * HOUR, true);
  assert.equal(g.summary().n, 0);
});

test('measured rates replace the first guess as results come in, and survive a restart', () => {
  let f = E.createForecaster();
  const guess = f.predict(0.7).h24;
  let t = T0;
  for (let d = 0; d < 60; d++) {
    f.note(topic(`story${d}x`), t);
    if (d % 10 !== 0) f.launch(key(`Story${d}x`, 'S', t + 30 * MIN), t + 30 * MIN); // nine of ten launch
    for (let m = 0; m <= 24 * 60; m += 3) f.step(t + m * MIN, true);
    t += 25 * HOUR;
  }
  assert.ok(Math.abs(f.predict(0.7).h24 - 0.9) < 0.05, `${f.predict(0.7).h24} is near what was measured, not ${guess}`);
  assert.equal(f.predict(0.1).n, 0, 'another band keeps its guess');
  f = E.createForecaster(JSON.parse(JSON.stringify(f.toJSON())));
  assert.equal(f.predict(0.7).n, 60);
});

test('confidence says what holds it down', () => {
  const c = (o) => E.forecastConfidence({ n: 40, sources: 3, known: true, listening: true, search: true, ...o });
  assert.equal(c().level, 'high');
  assert.ok(c({ n: 0 }).pct < c().pct);
  assert.match(c({ n: 0 }).holds.join(), /تقدير أولي/);
  assert.match(c({ n: 2 }).holds.join(), /توقعين سابقين/);
  assert.ok(c({ known: false }).pct <= 40);
  assert.equal(c({ known: false }).level, 'low');
  assert.match(c({ listening: false }).holds.join(), /الرادار/);
});

// A warm state with one loud story plus everything that must not be offered.
function loud() {
  let st = quiet();
  const items = [
    it('gtrends', 'golden ferret', { phrase: true, traffic: 20000, geo: 'US', headline: 'Golden Ferret goes viral on TikTok', w: 5 }),
    it('bsky', 'Golden Ferret', { phrase: true, w: 3 }), it('gnews', 'Golden Ferret melts hearts'), it('hn', 'Show HN: Golden Ferret'),
    it('gtrends', 'zork arena', { phrase: true, headline: 'Zork Arena shooting: two killed', w: 5 }),
    it('gtrends', 'luka zimble', { phrase: true, headline: 'Zimble scores winning goal in cup final', w: 5 }),
    it('gnews', 'Blurple due', { w: 3 }), it('hn', 'Why blurple', { w: 3 }), // one word, two headlines, no trend list
    it('coingecko', 'Zapcoin', { phrase: true }),
  ];
  st = N.updateTrends(st, items, T0);
  return { st, items, hot: N.hotTerms(st, T0, { limit: 120 }) };
}

test('the board offers the loud story and counts what it left out', () => {
  const { st, items, hot } = loud();
  const f = E.createForecaster();
  const b = E.earlySignals({ hot, items, state: st, now: T0, forecaster: f, recent: [], listening: true });
  assert.equal(b.known, true);
  const s = b.list[0];
  assert.deepEqual([s.name, s.kind, s.coins.status, s.level], ['Golden Ferret', 'animal', 'none', 'strong']);
  assert.ok(s.p.h1 < s.p.h24 && s.p.h24 > 40, JSON.stringify(s.p));
  assert.ok(s.why.length >= 2 && s.tickers.includes('FERRET'));
  assert.ok(!b.list.some((x) => /zork|zimble|zapcoin/.test(x.term)));
  assert.ok(b.dropped.tragedy >= 1 && b.dropped.sports >= 1 && b.dropped.thin >= 1, JSON.stringify([b.dropped, b.list.map((x) => x.term)]));
  assert.equal(f.summary().open >= 1, true, 'and it will be checked');
  // The same story once coins ride it: no chance to state, less to gain.
  const rec = (n) => Array.from({ length: n }, (_, i) => key('Golden Ferret', `GF${i}`, T0 - i * MIN));
  const crowd = E.earlySignals({ hot, items, state: st, now: T0, forecaster: f, recent: rec(12), listening: true }).list.find((x) => x.term === 'golden ferret');
  assert.deepEqual([crowd.coins.n, crowd.coins.status, crowd.p, crowd.level], [12, 'crowded', null, 'weak']);
  const first = E.earlySignals({ hot, items, state: st, now: T0, forecaster: f, recent: rec(2), listening: true }).list.find((x) => x.term === 'golden ferret');
  assert.equal(first.coins.status, 'first');
  assert.equal(first.coins.first.length, 2);
  assert.ok(crowd.score < first.score);
});

test('the reasons read like Arabic: one, two, a few, many', () => {
  const why = (search, sources) => {
    const st = { ...quiet(), updatedAt: T0, search: search ? { 'golden ferret': { t0: 1000, at: T0, geo: ['US'], ...search } } : {} };
    const hot = [{ term: 'golden ferret', rise: 8, heat: 12, sources, first: T0 - HOUR, crypto: false }];
    return E.earlySignals({ hot, items: [], state: st, now: T0, forecaster: E.createForecaster(), listening: true }).list[0].why.join(' | ');
  };
  const grew = (t, ms) => why({ t, at0: T0 - ms }, ['gtrends', 'bsky']);
  assert.match(grew(2000, HOUR), /زاد مرتين خلال ساعة( \||$)/);
  assert.match(grew(8000, 2 * HOUR), /زاد 8 مرات خلال ساعتين/);
  assert.match(grew(2500, 5 * HOUR), /زاد 2\.5 مرة خلال 5 ساعات/);
  assert.match(grew(14_000, 11 * HOUR), /زاد 14 مرة خلال 11 ساعة/);
  assert.match(grew(3000, 40 * MIN), /زاد 3 مرات خلال 40 دقيقة/);
  assert.match(grew(3000, 59.8 * MIN), /خلال ساعة/, 'an hour, not 60 minutes');
  assert.match(why(null, ['gtrends', 'bsky']), /منتشر بمصدرين: /);
  assert.match(why(null, ['gtrends', 'bsky', 'hn']), /منتشر بـ3 مصادر: /);
  assert.match(why({ t: 1500, at0: T0 - HOUR, geo: ['US', 'GB'] }, ['gtrends', 'bsky']), /ترند بدولتين/);
  assert.match(why({ t: 1500, at0: T0 - HOUR, geo: ['US', 'GB', 'CA'] }, ['gtrends', 'bsky']), /ترند بـ3 دول/);
});

test('before the usual levels are known nothing is called a strong signal', () => {
  const { items } = loud();
  const st = N.updateTrends(N.emptyTrends(), items, T0);
  const f = E.createForecaster();
  const b = E.earlySignals({ hot: N.hotTerms(st, T0, { limit: 120 }), items, state: st, now: T0, forecaster: f, recent: [], listening: true });
  assert.ok(b.list.length >= 1);
  assert.ok(b.list.every((s) => s.level !== 'strong' && s.confidence.level === 'low'));
  assert.equal(f.summary().open, 0, 'and no forecast is put on record');
});

function hunterWith(items, over = {}) {
  let t = T0;
  let now = items.before;
  const sent = [];
  const radar = { status: () => ({ state: 'open', counts: { create: 0 }, early: {} }), list: () => [], hourCount: () => 0, rescore: () => null };
  const h = createHunter({ radar, dir: null, now: () => t, send: (a) => sent.push(a), feeds: [{ id: 'f', fn: async () => now, parse: (x) => x }], log: { warn() {} }, ...over });
  return { h, sent, at: () => t, go: (ms) => { t += ms; }, feed: (x) => { now = x; } };
}

test('the server tells of a strong story before its first coin, once', async () => {
  const w = hunterWith({ before: [it('gnews', 'Senate passes budget')] });
  for (let k = 0; k < 13; k++) { await w.h.newsTick(); w.go(10 * MIN); }
  w.feed(loud().items);
  await w.h.newsTick();
  const e = w.h.snapshot().trends.early;
  assert.equal(e.list[0].name, 'Golden Ferret');
  const told = w.sent.filter((a) => a.kind === 'early');
  assert.equal(told.length, 1);
  assert.match(told[0].title, /Golden Ferret/);
  assert.match(told[0].body, /خلال ساعة.*خلال 6 ساعات.*خلال يوم/);
  assert.match(told[0].body, /لا تشتري/);
  w.go(10 * MIN);
  await w.h.newsTick();
  assert.equal(w.sent.filter((a) => a.kind === 'early').length, 1, 'not again the same day');
  // Its first coin arrives: the board says so within a minute.
  w.h.onLaunch({ mint: 'GF1'.padEnd(44, '1'), name: 'Golden Ferret', symbol: 'FERRET' });
  await w.h.tick();
  const after = w.h.snapshot().trends.early;
  assert.deepEqual([after.list[0].coins.status, after.list[0].p], ['first', null]);
  assert.ok(after.record.open >= 1);
});

test('a coin on a death earns no points and no alert', async () => {
  const w = hunterWith({ before: [it('gnews', 'Senate passes budget')] });
  for (let k = 0; k < 13; k++) { await w.h.newsTick(); w.go(10 * MIN); }
  w.feed(loud().items);
  await w.h.newsTick();
  const before = w.sent.length;
  const l = { mint: 'ZA'.padEnd(44, '1'), name: 'Zork Arena', symbol: 'ZORK' };
  w.h.onLaunch(l);
  assert.equal(l.trend, undefined);
  assert.equal(w.sent.length, before);
});

test('a meme is named by its quotation marks, not by an apostrophe', () => {
  const rss = (t) => `<rss><channel><item><title>${t}</title><link>https://knowyourmeme.com/memes/x</link></item></channel></rss>`;
  const name = (t) => N.itemsFromKym(rss(t), Date.now())[0].title;
  assert.equal(name("Melania Trump's Quote 'I Will Read The Book Now' From Her Reading Of 'Santa Mouse' Sparks Wave Of Memes Online"), 'I Will Read The Book Now');
  assert.equal(name("The 'I Want a Burger Hehe' Meme Explained"), 'I Want a Burger Hehe');
  assert.equal(name("Why 'Don't Tap The Glass' Is Everywhere"), "Don't Tap The Glass");
  assert.equal(name('What Is \u201cGroup 7\u201d? The Trend Explained'), 'Group 7');
  assert.equal(name("A Farmer's Cow and a Baker's Cat"), "A Farmer's Cow and a Baker's Cat", 'no quotation, so the whole headline');
});

test('what people look up about a thing is not a story of its own', () => {
  const terms = (title) => [...N.itemTerms({ title, src: 'gtrends', phrase: true })];
  for (const t of ['money purchase', 'prize money', 'payment dates', 'server status', 'funding']) assert.deepEqual(terms(t), [], t);
  assert.ok(terms('xbox server status').includes('xbox server status'), 'the search itself still counts');
});

test('a shelf of coins is not a story waiting for its first coin', () => {
  const now = Date.now();
  const hot = (term) => ({ term, heat: 9, rise: 5, sources: ['gnews', 'dexmetas', 'gtrends'], fresh: true, first: now, crypto: false, solo: true, plain: false });
  const item = (title) => ({ src: 'dexmetas', title, w: 2, at: now, phrase: true });
  const names = (list) => E.earlySignals({ hot: list.map(hot), items: list.map(item), state: N.emptyTrends(), now }).list.map((x) => x.term);
  assert.deepEqual(names(['dog', 'capybara']), ['capybara']);
  assert.deepEqual(names(['clima']), [], 'the weather, in the language it was looked up in');
});
