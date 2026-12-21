// A launch the on-chain check cannot measure, because it has too many trades to
// page back to its creation (most coins that graduate before the radar sees them
// are like this), is screened the way the meme section screens a coin: RugCheck
// and trench.bot. The screen's verdict counts in its score and its alert.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './mock-api.js';
import { setFetch, relaxLimits, clearCache } from '../docs/js/data/http.js';
import { setSocketFactory } from '../docs/js/data/pumpportal.js';
import { createRadar } from '../docs/js/engines/radarLive.js';
import { scoreLaunch, stubLaunch } from '../docs/js/engines/radar.js';
import { screenToken, toRow } from '../docs/js/engines/memes.js';
import { pairsFor, resumeTrench } from '../docs/js/data/solana.js';

relaxLimits();
const good = globalThis.MOCK_LAUNCHES.find((x) => x.key === 'good');
const M = globalThis.MOCK_MINTS;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
const AUTH = 'Auth11111111111111111111111111111111111111';

// The mock, except that every token's history is too long to reach its creation,
// and RugCheck's report for the good launch goes through `rug` when given and
// comes `delay` ms late. Returns the hosts asked, in order.
function busy({ rug, delay = 0, failHosts = [] } = {}) {
  clearCache();
  resumeTrench();
  const base = globalThis.createMockFetch({ failHosts });
  const hosts = [];
  let n = 0;
  setFetch(async (url, init) => {
    const u = new URL(url);
    hosts.push(u.hostname);
    const body = init?.body ? JSON.parse(init.body) : null;
    if (body?.method === 'getSignaturesForAddress') {
      n += 1;
      return json({ jsonrpc: '2.0', id: body.id, result: Array.from({ length: 1000 }, (_, i) => ({ signature: `busy${n}-${i}`, slot: 900_000 - n * 1000 - i, err: null })) });
    }
    if (u.hostname === 'api.rugcheck.xyz' && u.pathname.includes(good.mint)) {
      if (delay) await sleep(delay);
      if (rug) return json(rug(await (await base(url, init)).json()));
    }
    return base(url, init);
  });
  return hosts;
}

async function settled(radar, mint, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const l = radar.get(mint);
    if (l?.safety && !l.safety.running && l.forensics && !l.forensics.running) return l;
    await sleep(10);
  }
  throw new Error('the check and the screen did not finish');
}

test('a launch too busy for the on-chain check gets the meme safety screen instead', async () => {
  const hosts = busy();
  const radar = createRadar({ getSettings: () => ({}), throttleMs: 1 });
  try {
    await radar.lookup(good.mint);
    const fz = await radar.inspect(good.mint);
    assert.equal(fz.tooMany, true);
    const l = radar.get(good.mint);
    assert.equal(l.safety?.running, undefined, 'screened before the check resolves');
    const pair = (await pairsFor([good.mint])).get(good.mint);
    const direct = await screenToken(toRow(pair));
    assert.equal(l.safety.level, direct.screen.level, 'the same screen as the meme section');
    assert.equal(l.safety.level, 'caution');
    assert.deepEqual(l.safety.ar.warnings, direct.screen.ar.warnings);
    assert.ok(hosts.includes('api.rugcheck.xyz'));
    assert.ok(hosts.includes('trench.bot'), 'bundles from trench.bot');
    assert.ok(l.flags.some((x) => x.level === 'warn' && x.text.startsWith('الفحص الأمني نبّه')), JSON.stringify(l.flags));
  } finally {
    radar.stop();
    setFetch(globalThis.createMockFetch());
  }
});

test('a launch the chain check measured is not screened, and a later measurement replaces an earlier screen', async () => {
  const hosts = [];
  const base = globalThis.createMockFetch();
  setFetch((url, init) => { hosts.push(new URL(url).hostname); return base(url, init); });
  const radar = createRadar({ getSettings: () => ({}), throttleMs: 1 });
  try {
    await radar.lookup(good.mint);
    radar.get(good.mint).safety = { level: 'avoid', ar: { hard_red_flags: ['x'] }, checkedAt: 1 };
    const fz = await radar.inspect(good.mint);
    assert.equal(fz.tooMany, undefined);
    assert.equal(radar.get(good.mint).safety, undefined);
    assert.notEqual(radar.get(good.mint).verdict, 'danger', 'the old screen no longer counts');
    assert.ok(!hosts.includes('api.rugcheck.xyz'));
  } finally {
    radar.stop();
    setFetch(globalThis.createMockFetch());
  }
});

test('a busy launch that fails the safety screen is danger and sends no promising alert', async () => {
  busy({ rug: (r) => ({ ...r, mintAuthority: AUTH, token: { ...r.token, mintAuthority: AUTH } }) });
  const got = [];
  setSocketFactory((url) => new globalThis.MockWebSocket(url));
  const radar = createRadar({ getSettings: () => ({ radarMinScore: 40 }), onAlert: (a) => got.push(a), throttleMs: 1, earlyMs: 10 });
  radar.start();
  try {
    const l = await settled(radar, good.mint);
    await sleep(50);
    assert.equal(l.forensics.tooMany, true);
    assert.equal(l.safety.level, 'avoid');
    assert.equal(l.verdict, 'danger');
    const flag = l.flags.find((x) => x.level === 'danger' && x.text.startsWith('فشلت في الفحص الأمني'));
    assert.ok(flag, JSON.stringify(l.flags));
    assert.match(flag.text, /صلاحية السكّ/);
    assert.equal(got.filter((a) => a.mint === good.mint && a.kind === 'score').length, 0);
  } finally {
    radar.stop();
    setFetch(globalThis.createMockFetch());
  }
});

test('the promising alert of a busy launch waits for the screen and says what it found', async () => {
  busy({ delay: 200 });
  const got = [];
  setSocketFactory((url) => new globalThis.MockWebSocket(url));
  const radar = createRadar({ getSettings: () => ({ radarMinScore: 40 }), onAlert: (a) => got.push(a), throttleMs: 1, earlyMs: 10 });
  radar.start();
  try {
    // Rescored while RugCheck is still answering: no alert yet.
    const end = Date.now() + 3000;
    while (!radar.get(good.mint)?.safety?.running && Date.now() < end) await sleep(5);
    assert.equal(radar.get(good.mint)?.safety?.running, true, 'screening');
    await radar.lookup(good.mint);
    assert.equal(got.filter((x) => x.mint === good.mint && x.kind === 'score').length, 0, 'not before the screen');
    const l = await settled(radar, good.mint);
    await sleep(50);
    assert.equal(l.safety.level, 'caution');
    assert.equal(l.verdict, 'promising');
    const a = got.filter((x) => x.mint === good.mint && x.kind === 'score');
    assert.equal(a.length, 1);
    assert.ok(a[0].title.includes('الفحص الأمني نبّه'), a[0].title);
    assert.ok(!a[0].title.includes('عمليات كتير'), a[0].title);
  } finally {
    radar.stop();
    setFetch(globalThis.createMockFetch());
  }
});

test('when RugCheck does not answer, the screen says so and the alert claims no screen', async () => {
  busy({ failHosts: ['api.rugcheck.xyz'] });
  const got = [];
  setSocketFactory((url) => new globalThis.MockWebSocket(url));
  const radar = createRadar({ getSettings: () => ({ radarMinScore: 40 }), onAlert: (a) => got.push(a), throttleMs: 1, earlyMs: 10 });
  radar.start();
  try {
    const l = await settled(radar, good.mint, 8000);
    await sleep(50);
    assert.ok(l.safety.error, JSON.stringify(l.safety));
    assert.equal(l.safety.level, undefined);
    assert.ok(!l.flags.some((x) => x.text.includes('الفحص الأمني')), JSON.stringify(l.flags));
    const a = got.find((x) => x.mint === good.mint && x.kind === 'score');
    assert.ok(a && a.title.includes('عمليات كتير'), a?.title);
  } finally {
    radar.stop();
    setFetch(globalThis.createMockFetch());
  }
});

test('a pump.fun coin that graduated still gets its bundles from trench.bot; other coins do not', async () => {
  const hosts = [];
  const base = globalThis.createMockFetch();
  setFetch((url, init) => { hosts.push(new URL(url).hostname); return base(url, init); });
  try {
    const pair = (await pairsFor([good.mint])).get(good.mint);
    const r = await screenToken({ ...toRow(pair), dexId: 'pumpswap' });
    assert.equal(r.sources.bundled_pct, 'trench');
    assert.equal(r.screen.level, 'caution', 'not incomplete for want of bundles');
    hosts.length = 0;
    const other = (await pairsFor([M.pass])).get(M.pass);
    const r2 = await screenToken({ ...toRow(other), mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', dexId: 'raydium' });
    assert.ok(hosts.includes('api.rugcheck.xyz'));
    assert.ok(!hosts.includes('trench.bot'), 'trench.bot only knows pump.fun launches');
    assert.equal(r2.sources.bundled_pct, undefined);
  } finally {
    setFetch(globalThis.createMockFetch());
  }
});

test('how each safety verdict moves a launch\'s score, in words that never call a coin safe', () => {
  const now = 1_800_000_000_000;
  const make = (safety) => Object.assign(stubLaunch(good.mint, now - 60_000, 'created'), {
    symbol: 'GCAT', name: 'Good Cat', creatorCount: 1, cloneCount: 0, metaStatus: 'ok',
    meta: { twitter: 'https://x.com/gcat', telegram: 'https://t.me/gcat' },
    forensics: { tooMany: true, txCount: 3000 }, safety,
  });
  const base = scoreLaunch(make(undefined), { now });
  const ar = { hard_red_flags: ['صلاحية السكّ (Mint) غير ملغاة: المطوّر يقدر يطبع عملات جديدة.'], warnings: ['السيولة أقل من 20,000$'], unknown_required: ['المحافظ المجمّعة (Bundles) %'] };
  const passed = scoreLaunch(make({ level: 'passed', ar: { ...ar, hard_red_flags: [], warnings: [], unknown_required: [] } }), { now });
  const caution = scoreLaunch(make({ level: 'caution', ar }), { now });
  const incomplete = scoreLaunch(make({ level: 'incomplete', ar }), { now });
  const avoid = scoreLaunch(make({ level: 'avoid', ar }), { now });
  assert.equal(passed.score, base.score + 6);
  assert.ok(passed.flags.some((x) => x.level === 'good' && x.text === 'اجتازت الفحص الأمني (RugCheck)'));
  assert.equal(caution.score, base.score - 8);
  assert.ok(caution.flags.some((x) => x.level === 'warn' && x.text.includes('السيولة أقل من 20,000$')));
  assert.equal(incomplete.score, base.score);
  assert.ok(incomplete.flags.some((x) => x.level === 'info' && x.text.includes('المحافظ المجمّعة')));
  assert.equal(avoid.verdict, 'danger');
  assert.ok(avoid.flags.some((x) => x.level === 'danger' && x.text.includes('صلاحية السكّ')));
  for (const s of [{ running: true }, { error: 'down' }]) assert.equal(scoreLaunch(make(s), { now }).score, base.score, JSON.stringify(s));
  for (const r of [passed, caution, incomplete, avoid]) assert.ok(r.flags.every((x) => !x.text.includes('آمنة')), 'never "safe"');
});

test('a launch page lists what the safety screen failed on, warned about and could not find', async () => {
  const { screenDetails } = await import('../docs/js/ui/parts.js');
  const out = String(screenDetails({ level: 'avoid', ar: { verdict: 'تجنّبها', hard_red_flags: ['صلاحية السكّ <b>غير ملغاة</b>'], warnings: [], unknown_required: ['المحافظ المجمّعة (Bundles) %'], notes: [] }, checkedAt: Date.now() }));
  assert.match(out, /class="verdict avoid"/);
  assert.match(out, /علامات خطر/);
  assert.match(out, /صلاحية السكّ &lt;b&gt;غير ملغاة&lt;\/b&gt;/, 'reasons are escaped');
  assert.ok(!out.includes('تحذيرات'), 'no empty list');
  assert.match(out, /حقول أساسية مجهولة/);
  assert.match(out, /RugCheck/);
  assert.ok(!out.includes('آمنة'));
});

test('after trench.bot fails, screens leave it alone for a while instead of waiting on it each time', async () => {
  const { resumeTrench } = await import('../docs/js/data/solana.js');
  resumeTrench();
  clearCache();
  const hosts = [];
  const base = globalThis.createMockFetch({ failHosts: ['trench.bot'] });
  setFetch((url, init) => { hosts.push(new URL(url).hostname); return base(url, init); });
  const asked = () => hosts.filter((h) => h === 'trench.bot').length;
  try {
    const pair = (await pairsFor([good.mint])).get(good.mint);
    const a = await screenToken(toRow(pair));
    assert.equal(asked(), 1);
    assert.equal(a.screen.level, 'incomplete', 'bundles unknown without trench.bot');
    await screenToken({ ...toRow(pair), mint: M.pass });
    assert.equal(asked(), 1, 'not asked again while paused');
    resumeTrench();
    await screenToken({ ...toRow(pair), mint: M.moon });
    assert.equal(asked(), 2, 'asked again once resumed');
  } finally {
    resumeTrench();
    setFetch(globalThis.createMockFetch());
  }
});
