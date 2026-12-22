// The watcher's server parts: the read-only API, the Telegram commands, the
// hunter's minute and news ticks, and how unsent paper trades settle.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { request } from 'node:http';
import './mock-api.js';
import { setFetch, relaxLimits, clearCache } from '../docs/js/data/http.js';
import { withPrices } from './helpers.mjs';
import { createApi } from '../monitor/api.mjs';
import { createCommandBot, commandReply, HELP } from '../monitor/telegram.mjs';
import { createHunter, hunterLine } from '../monitor/hunter.mjs';
import { collectOutcomes, settleOutcomes } from '../monitor/watch.mjs';
import { dataDir } from '../monitor/store.mjs';

relaxLimits();
setFetch(globalThis.createMockFetch());
const MIN = 60_000;

function get(port, path, headers = {}, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('the API serves health and the snapshot read-only, to the app origin only', async () => {
  let calls = 0;
  const big = { picks: Array.from({ length: 50 }, (_, i) => ({ id: `p${i}`, text: 'x'.repeat(40) })) };
  const api = createApi({ snapshot: () => { calls += 1; return big; }, health: () => ({ ok: true }), perMinute: 6, log: { warn() {} } });
  await new Promise((r) => api.listen(0, '127.0.0.1', r));
  const { port } = api.address();
  try {
    const h = await get(port, '/health');
    assert.equal(h.status, 200);
    assert.deepEqual(JSON.parse(h.body), { ok: true });
    assert.equal(h.headers['access-control-allow-origin'], undefined, 'no origin, no CORS header');
    const app = await get(port, '/api/v1/snapshot', { Origin: 'https://premiumshineclean-cyber.github.io', 'Accept-Encoding': 'gzip' });
    assert.equal(app.headers['access-control-allow-origin'], 'https://premiumshineclean-cyber.github.io');
    assert.equal(app.headers['content-encoding'], 'gzip');
    assert.equal(JSON.parse(gunzipSync(app.body)).picks.length, 50);
    const other = await get(port, '/api/v1/snapshot', { Origin: 'https://evil.example' });
    assert.equal(other.headers['access-control-allow-origin'], undefined);
    assert.equal(calls, 1, 'one snapshot for both reads within five seconds');
    assert.equal((await get(port, '/api/v1/snapshot', {}, 'POST')).status, 405);
    assert.equal((await get(port, '/nope')).status, 404);
    assert.equal((await get(port, '/health', {}, 'OPTIONS')).status, 204);
    assert.equal((await get(port, '/health')).status, 429, 'seventh request in a minute');
  } finally {
    api.close();
  }
});

test('a broken snapshot answers 500 without killing the server', async () => {
  const api = createApi({ snapshot: () => { throw new Error('boom'); }, health: () => ({ ok: true }), log: { warn() {} } });
  await new Promise((r) => api.listen(0, '127.0.0.1', r));
  try {
    assert.equal((await get(api.address().port, '/api/v1/snapshot')).status, 500);
    assert.equal((await get(api.address().port, '/health')).status, 200);
  } finally {
    api.close();
  }
});

function fakeTelegram(script) {
  const sent = [];
  let polls = 0;
  const fetchImpl = async (url, init) => {
    const method = url.split('/').pop();
    const body = JSON.parse(init.body);
    if (method === 'getUpdates') {
      polls += 1;
      const next = script.shift();
      if (!next) return new Response(JSON.stringify({ ok: true, result: [] }), { status: 409 });
      return new Response(JSON.stringify(next.body ?? { ok: true, result: next }), { status: next.status || 200 });
    }
    if (method === 'sendMessage') sent.push(body);
    return new Response('{"ok":true}', { status: 200 });
  };
  return { fetchImpl, sent, polls: () => polls };
}

const msg = (id, chat, text, type = 'private') => ({ update_id: id, message: { chat: { id: chat, type }, text } });

test('the command bot links its first private chat and answers only it', async () => {
  const tg = fakeTelegram([
    [msg(0, 444, 'hi all', 'group'), msg(1, 111, 'hi')],
    [msg(2, 222, '/top'), msg(3, 111, '/top'), msg(4, 333, '/status', 'group')],
    [msg(5, 111, '/paper@MonerBot')],
  ]);
  const handlers = { top: () => 'TOP', paper: () => 'PAPER', trends: () => 'TRENDS', status: () => 'STATUS' };
  const dir = mkdtempSync(join(tmpdir(), 'tg-'));
  const bot = createCommandBot({ token: 't', dir, handlers, env: {}, fetchImpl: tg.fetchImpl, log: { warn() {} } });
  bot.start();
  for (let i = 0; i < 50 && tg.polls() < 4; i++) await new Promise((r) => setTimeout(r, 10));
  bot.stop();
  assert.equal(bot.owner, '111');
  assert.match(tg.sent[0].text, /تم ربط البوت/);
  assert.deepEqual(tg.sent.slice(1).map((m) => [m.chat_id, m.text]), [['111', 'TOP'], ['111', 'PAPER']], 'a stranger and a group get nothing');
  assert.equal(tg.polls(), 4, 'a 409 stops the polling');
  assert.ok(existsSync(join(dir, 'telegram.json')));
  // The owner survives a restart.
  const again = createCommandBot({ token: 't', dir, handlers, env: {}, fetchImpl: tg.fetchImpl, log: { warn() {} } });
  assert.equal(again.owner, '111');
  const pinned = createCommandBot({ token: 't', dir: null, handlers, env: { TELEGRAM_CHAT_ID: '999' }, fetchImpl: tg.fetchImpl });
  assert.equal(pinned.owner, '999');
  rmSync(dir, { recursive: true, force: true });
});

test('commands map to their answers and anything else gets the help', () => {
  const h = { top: () => 'T', paper: () => 'P', trends: () => 'R', status: () => 'S' };
  assert.equal(commandReply('/TOP', h), 'T');
  assert.equal(commandReply('/trends now', h), 'R');
  assert.equal(commandReply('hello', h), HELP);
});

function cleanLaunch(over = {}) {
  return {
    mint: 'GdCat111111111111111111111111111111111111', symbol: 'GOOD', name: 'Good Cat', verdict: 'promising', stage: 'fresh', score: 95, flags: [{ level: 'good', text: 'عنده تويتر' }],
    createdAt: 0, migrated: false, seen: 'created', creatorCount: 1, cloneCount: 0, devBuyTokens: 20e6, early: 'ok',
    metaStatus: 'ok', meta: { twitter: 'https://x.com/a', telegram: '', website: '', description: 'cat' },
    forensics: { devSold: false, bundlePct: 0, sniperPct: 0, top10Pct: 10, devBoughtPct: 2 },
    market: { priceUsd: 0.0001 },
    ...over,
  };
}

function fakeRadar(launches) {
  const rescored = [];
  return {
    launches,
    rescored,
    list: (filter = 'promising') => (filter === 'promising' ? launches.filter((l) => l.verdict === 'promising') : launches),
    rescore: (mint) => { rescored.push(mint); return launches.find((l) => l.mint === mint) || null; },
    status: () => ({ state: 'open', counts: { create: launches.length, migrate: 0, other: 0 }, early: {}, lastAt: 0 }),
    hourCount: () => launches.length,
  };
}

const feed = (items) => ({ id: 'f', fn: async () => items, parse: (x) => x });

test('the hunter paper-buys a clean launch, learns from it and keeps its notes', async (ctx) => {
  let t = 1_800_000_000_000;
  const dir = mkdtempSync(join(tmpdir(), 'hunter-'));
  const l = cleanLaunch({ createdAt: t - 2 * MIN });
  const radar = fakeRadar([l]);
  const sent = [];
  const prices = { [l.mint]: 0.00011 };
  setFetch(withPrices(prices, globalThis.createMockFetch()));
  ctx.after(() => setFetch(globalThis.createMockFetch()));
  const h = createHunter({ radar, dir, persistent: true, now: () => t, send: (a) => sent.push(a), feeds: [], log: { warn() {} } });
  await h.tick();
  let s = h.snapshot();
  assert.equal(s.paper.spot.open.length, 1);
  assert.equal(s.paper.spot.open[0].kind, 'launch');
  assert.equal(s.paper.spot.open[0].entry, 0.00011, 'at the price of the moment, not the radar\'s last one');
  assert.equal(s.learn.pending, 1, 'registered for its label in 24 h');
  assert.equal(s.picks.list[0].kind, 'launch');
  h.onMigrate(l);
  delete prices[l.mint];
  clearCache();
  t += 25 * 3600_000;
  await h.tick();
  s = h.snapshot();
  assert.equal(s.learn.labelled, 1);
  assert.equal(s.learn.graduated, 1);
  assert.equal(s.paper.spot.closed.length, 1, 'closed after 24 h without a price');
  assert.match(hunterLine(s), /spot paper 0 open, 1 closed/);
  h.save();
  const again = createHunter({ radar: fakeRadar([]), dir, now: () => t, feeds: [] });
  assert.equal(again.snapshot().paper.spot.closed.length, 1, 'paper trades survive a restart');
  assert.equal(again.snapshot().learn.labelled, 1, 'and so does the learning');
  assert.ok(existsSync(join(dir, 'spot.json')));
  rmSync(dir, { recursive: true, force: true });
});

test('the hunter flags the first launches on a hot world trend once its baseline is warm', async () => {
  let t = 1_800_000_000_000;
  const it = (src, title) => ({ src, title, url: 'https://e/x', at: t, w: 2 });
  let items = [it('gnews', 'Senate passes budget'), it('reddit', 'Senate budget talks')];
  const feeds = [feed(null)];
  feeds[0].fn = async () => items;
  const sent = [];
  const radar = fakeRadar([]);
  const h = createHunter({ radar, dir: null, now: () => t, send: (a) => sent.push(a), feeds, log: { warn() {} } });
  for (let k = 0; k < 12; k++) { await h.newsTick(); t += 10 * MIN; }
  items = [...items, it('gnews', 'Glorbo stuns the world'), it('reddit', 'Glorbo memes everywhere'), it('hn', 'Glorbo explained')];
  await h.newsTick();
  const s = h.snapshot();
  assert.equal(s.trends.warm, true);
  assert.ok(s.trends.prelaunch.some((p) => p.term === 'glorbo' && p.launches === 0), 'a hot story with no coin yet');
  for (let k = 0; k < 5; k++) {
    const l = cleanLaunch({ mint: `G${k}`.padEnd(44, '1'), name: 'Glorbo', symbol: 'GLORBO', createdAt: t });
    h.onLaunch(l);
    assert.equal(l.trend.term, 'glorbo');
  }
  assert.equal(sent.length, 3, 'only the first three coins on a trend are announced');
  assert.match(sent[0].title, /ترند عالمي «glorbo»/);
  assert.match(sent[0].body, /لسا ما انفحصت/);
  await h.tick();
  assert.equal(h.snapshot().trends.prelaunch.find((p) => p.term === 'glorbo').launches, 5);
  assert.match(h.replies.trends(), /5 عملات انطلقت عليه/);
});

test('a trend still learning its baseline tags launches but sends nothing', async () => {
  const t = 1_800_000_000_000;
  const it = (src, title) => ({ src, title, url: 'https://e/x', at: t, w: 2 });
  const sent = [];
  // Google Trends counts from the first tick; the news alone would not.
  const h = createHunter({ radar: null, dir: null, now: () => t, send: (a) => sent.push(a), feeds: [feed([it('gtrends', 'Glorbo'), it('gnews', 'Glorbo stuns'), it('reddit', 'Glorbo again')])], log: { warn() {} } });
  await h.newsTick();
  const l = cleanLaunch({ name: 'Glorbo', symbol: 'GLORBO', createdAt: t });
  h.onLaunch(l);
  assert.equal(l.trend.term, 'glorbo');
  assert.equal(sent.length, 0);
  assert.deepEqual(h.snapshot().trends.prelaunch, [], 'no "before launch" list until the usual levels are known');
});

test('a launch named with one word of a hot phrase still rides it', async () => {
  const t = 1_800_000_000_000;
  const h = createHunter({ radar: null, dir: null, now: () => t, feeds: [feed([{ src: 'gtrends', title: 'zork festival', url: 'https://e/x', at: t, w: 3, phrase: true }])], log: { warn() {} } });
  await h.newsTick();
  assert.ok(!h.snapshot().trends.hot.some((x) => x.term === 'zork'), 'the page shows the phrase, not its word');
  const l = cleanLaunch({ name: 'Zork', symbol: 'ZORK', createdAt: t });
  h.onLaunch(l);
  assert.equal(l.trend?.term, 'zork');
  assert.equal(l.trend.boost, 8, 'its ticker is the word: the full boost');
});

test('a failing feed rests longer each time and the others keep going', async () => {
  let t = 1_800_000_000_000;
  let calls = 0;
  const bad = { id: 'bad', fn: async () => { calls += 1; throw new Error('HTTP 403'); }, parse: (x) => x };
  const good = feed([{ src: 'gnews', title: 'Glorbo', url: '', at: t, w: 2 }]);
  good.id = 'good';
  const h = createHunter({ radar: null, dir: null, now: () => t, feeds: [bad, good], log: { warn() {} } });
  await h.newsTick();
  t += 5 * MIN;
  await h.newsTick();
  assert.equal(calls, 1, 'resting for 10 minutes');
  t += 6 * MIN;
  await h.newsTick();
  assert.equal(calls, 2);
  const f = h.snapshot().trends.feeds;
  assert.equal(f.bad.error, 'HTTP 403');
  assert.equal(f.bad.pausedUntil, t + 20 * MIN, 'then 20');
  assert.equal(f.good.items, 1);
  assert.match(h.replies.status(), /مصادر الأخبار الشغّالة: 1 من 2/);
});

test('a paper trade whose signal was never sent settles without a message', () => {
  const state = {
    seen: {},
    tracked: [
      { id: 'a', status: 'closed', sent: false, R: 1, exitAt: 1 },
      { id: 'b', status: 'closed', sent: true, R: -1, exitAt: 2 },
      { id: 'c', status: 'closed', R: 2, exitAt: 3 },
      { id: 'd', status: 'open', sent: false },
    ],
  };
  assert.deepEqual(collectOutcomes(state).map((x) => x.key), ['out|b', 'out|c'], 'older trades without the flag were all sent');
  settleOutcomes(state, ['out|b']);
  assert.deepEqual(state.ledger.map((x) => x.id), ['a', 'b']);
  assert.deepEqual(state.tracked.map((x) => x.id), ['c', 'd']);
});

test('the data folder is the volume when one is attached', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vol-'));
  assert.deepEqual(dataDir({ RAILWAY_VOLUME_MOUNT_PATH: dir }), { dir, persistent: true });
  assert.deepEqual(dataDir({ DATA_DIR: dir }), { dir, persistent: true });
  const local = dataDir({ RAILWAY_VOLUME_MOUNT_PATH: join(dir, 'missing') });
  assert.equal(local.persistent, existsSync('/data'));
  rmSync(dir, { recursive: true, force: true });
});
