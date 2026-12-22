// The app's side of the watcher: reading its snapshot without hammering a
// server that is down, and only trusting well-formed picks from it.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const mem = new Map();
globalThis.localStorage ??= { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
globalThis.document ??= { visibilityState: 'visible', addEventListener() {}, getElementById() { return null; } };

const { setFetch, relaxLimits } = await import('../docs/js/data/http.js');
const { server, serverUrl, loadServer, forgetServer } = await import('../docs/js/data/server.js');
const { setSettings, db } = await import('../docs/js/store.js');
const { serverPicksOf, choosePicks, render } = await import('../docs/js/views/hunt.js');

relaxLimits();
const SNAP = { v: 1, at: 1, picks: { at: 1, list: [], compare: [] } };

function fakeFetch(answer) {
  const calls = [];
  setFetch(async (url) => {
    calls.push(String(url));
    const a = answer();
    if (a instanceof Error) throw a;
    return new Response(JSON.stringify(a), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  return calls;
}

test('the server address must be a bare https origin', () => {
  const keep = db.settings.serverUrl;
  for (const [given, want] of [['https://w.up.railway.app', 'https://w.up.railway.app'], ['https://w.up.railway.app/', 'https://w.up.railway.app'], ['http://w.up.railway.app', ''], ['https://w.up.railway.app/api', ''], ['', '']]) {
    setSettings({ serverUrl: given });
    assert.equal(serverUrl(), want, given);
  }
  setSettings({ serverUrl: keep });
});

test('a server that is down is not read again on every redraw, only when asked', async () => {
  setSettings({ serverUrl: 'https://w.up.railway.app' });
  forgetServer();
  const calls = fakeFetch(() => new TypeError('Failed to fetch'));
  await loadServer();
  const first = calls.length;
  assert.ok(first >= 1);
  assert.ok(server.error);
  await loadServer();
  await loadServer();
  assert.equal(calls.length, first, 'a redraw right after a failure must not read again');
  await loadServer({ maxAgeMs: 0 });
  assert.ok(calls.length > first, 'the hunt button reads again');
  assert.ok(calls.every((u) => u === 'https://w.up.railway.app/api/v1/snapshot'));
});

test('a good snapshot is kept and reused while fresh; a bad one never replaces it', async () => {
  setSettings({ serverUrl: 'https://w.up.railway.app' });
  forgetServer();
  let answer = SNAP;
  const calls = fakeFetch(() => answer);
  await loadServer({ maxAgeMs: 0 });
  assert.equal(server.error, '');
  assert.equal(server.snap.v, 1);
  await loadServer();
  assert.equal(calls.length, 1, 'fresh snapshot is reused');
  answer = { v: 2 };
  await loadServer({ maxAgeMs: 0 });
  assert.ok(server.error);
  assert.equal(server.snap.v, 1, 'the last good snapshot stays');
  forgetServer();
  assert.equal(server.snap, null);
});

test('only well-formed picks with in-app links get through from the snapshot', () => {
  const snap = {
    scans: { at: 500 },
    picks: {
      at: 400,
      compare: ['ليش الأولى أفضل', { evil: 1 }],
      list: [
        { kind: 'perp', title: 'BTC', score: '71.4', parts: [], href: '#/perp/BTC' },
        { kind: 'meme', title: 'X', score: 60, parts: [], href: 'javascript:alert(1)' },
        { kind: 'perp', title: 'NOPE', score: 'high', parts: [], href: '#/' },
        { kind: 'virus', title: 'V', score: 90, parts: [], href: '#/' },
        { kind: 'launch', title: 'L', score: 50, href: '#/launch/abc' },
      ],
    },
  };
  const r = serverPicksOf(snap);
  assert.equal(r.at, 500);
  assert.deepEqual(r.list.map((p) => [p.title, p.score, p.href]), [['BTC', 71, '#/perp/BTC'], ['X', 60, '#/']]);
  assert.deepEqual(r.compare, ['ليش الأولى أفضل']);
  assert.equal(serverPicksOf({}), null);
});

test('a weak best pick is shown as the least weak, never as the trade to take', () => {
  server.snap = { v: 1, scans: { at: 1 }, picks: { list: [{ kind: 'launch', title: 'RADAR', score: 41, parts: [{ label: 'تقييم الرادار', pts: 25 }], href: '#/launch/abc' }], compare: [] } };
  const weak = String(render());
  assert.match(weak, /ولا صفقة قوية هلق/);
  assert.match(weak, /الأعلى تقييماً/);
  assert.doesNotMatch(weak, /الأفضل هلق/);
  server.snap.picks.list[0].score = 70;
  const strong = String(render());
  assert.match(strong, /الأفضل هلق/);
  assert.doesNotMatch(strong, /ولا صفقة قوية/);
  forgetServer();
});

test('the newer scan decides whose picks are shown', () => {
  const phone = { source: 'phone', at: 100, list: [] };
  const srv = { source: 'server', at: 200, list: [] };
  assert.equal(choosePicks(phone, srv).source, 'server');
  assert.equal(choosePicks({ ...phone, at: 300 }, srv).source, 'phone');
  assert.equal(choosePicks(null, srv).source, 'server');
  assert.equal(choosePicks(phone, null).source, 'phone');
});
