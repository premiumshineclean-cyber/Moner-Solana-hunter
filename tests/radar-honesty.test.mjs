// What the radar may claim: a partial on-chain read or an unread holder list is
// never a pass, history keeps what the serial-launcher check needs, the stream
// backs off from a server that keeps closing it, and token text cannot become a
// link in a Telegram message.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as R from '../docs/js/engines/radar.js';
import { openStream, setSocketFactory } from '../docs/js/data/pumpportal.js';
import { radarMessage } from '../monitor/live.mjs';

const NOW = 1_800_000_000_000;
const MINT = 'GdCat11111111111111111111111111111111111pump';
const launch = (forensics) => ({
  mint: MINT, seen: 'created', createdAt: NOW - 60_000, creatorCount: 1, cloneCount: 0,
  metaStatus: 'ok', meta: { twitter: 'https://x.com/goodcat', telegram: '', website: '' }, forensics,
});
const fz = (over = {}) => ({ bundlePct: 2, sniperPct: 3, top10Pct: 20, devSold: false, devBoughtPct: 3, read: 6, missing: 0, partial: false, bundlers: 1, snipers: 1, ...over });
const okOf = (items, text) => items.find((x) => x.text.includes(text)).ok;
const cleanFlag = (r) => r.flags.some((f) => f.text.startsWith('فحص السلسلة ما لقى'));

test('a partial on-chain read never counts as a pass', () => {
  const l = launch(fz({ partial: true, read: 4, missing: 3 }));
  const items = R.checklist(l);
  assert.equal(okOf(items, 'المجمّعة'), null);
  assert.equal(okOf(items, 'القنّاصون'), null);
  const r = R.scoreLaunch(l, { now: NOW });
  assert.ok(!cleanFlag(r), 'no clean-check bonus');
  assert.ok(r.flags.some((f) => f.level === 'info' && f.text.includes('ناقص')));
  const failing = R.checklist(launch(fz({ partial: true, bundlePct: 12, sniperPct: 20 })));
  assert.equal(okOf(failing, 'المجمّعة'), false, 'a partial read that already fails still fails');
  assert.equal(okOf(failing, 'القنّاصون'), false);
});

test('an unread top 10 earns no clean-check bonus', () => {
  const unread = R.scoreLaunch(launch(fz({ top10Pct: NaN })), { now: NOW });
  const full = R.scoreLaunch(launch(fz()), { now: NOW });
  assert.ok(!cleanFlag(unread));
  assert.ok(cleanFlag(full));
  assert.equal(full.score - unread.score, 10);
});

test('history keeps repeat creators before newer one-off launches', () => {
  const hist = { creators: { Repeat: [NOW - 5 * 3600_000, NOW - 4 * 3600_000] }, names: {} };
  for (let i = 0; i < 10; i++) hist.creators[`One${i}`] = [NOW - i * 1000];
  hist.names['s:spam'] = Array.from({ length: 50 }, (_, i) => NOW - i * 60_000);
  const out = R.pruneHistory(hist, NOW, 25);
  assert.deepEqual(out.creators.Repeat, hist.creators.Repeat, 'the repeat creator survives');
  assert.equal(out.names['s:spam'].length, 20, 'at most 20 times per key');
  assert.deepEqual(Object.keys(out.creators).sort(), ['One0', 'One1', 'One2', 'Repeat'], 'then the newest one-off launches fill the rest');
});

class Sock {
  constructor() { this.readyState = 0; Sock.all.push(this); }
  send() {}
  close() { this.drop(1006); }
  open() { this.readyState = 1; this.onopen?.(); }
  drop(code = 1000) { this.readyState = 3; this.onclose?.({ code }); }
}
Sock.all = [];

function harness(silentMs) {
  const timers = { later: [], ticks: [] };
  timers.setTimeout = (fn) => { timers.later.push(fn); return timers.later.length; };
  timers.clearTimeout = () => {};
  timers.setInterval = (fn) => { timers.ticks.push(fn); return 1; };
  timers.clearInterval = () => {};
  const seen = [];
  setSocketFactory(() => new Sock());
  const handle = openStream({ onMessage() {}, onStatus: (s) => seen.push(s), timers, ...(silentMs ? { silentMs } : {}) });
  return { timers, seen, handle };
}

function withClock(start, fn) {
  const real = Date.now;
  const clock = { t: start };
  Date.now = () => clock.t;
  try { fn(clock); } finally {
    Date.now = real;
    setSocketFactory(null);
  }
}

test('a stream the server keeps closing backs off instead of redialling every 2 seconds', () => {
  withClock(1_000_000, (clock) => {
    Sock.all = [];
    const { timers, seen, handle } = harness();
    for (let i = 0; i < 3; i++) {
      Sock.all.at(-1).open();
      clock.t += 1000;
      Sock.all.at(-1).drop();
      timers.later.at(-1)();
    }
    const waits = () => seen.filter((s) => s.state === 'waiting').map((s) => s.wait);
    assert.deepEqual(waits(), [2000, 4000, 8000]);
    Sock.all.at(-1).open();
    clock.t += 60_000;
    Sock.all.at(-1).drop();
    assert.equal(waits().at(-1), 2000, 'a connection that held starts the back-off over');
    handle.close();
  });
});

test('a connection stuck while dialling is closed and dialled again', () => {
  withClock(5_000_000, (clock) => {
    Sock.all = [];
    const { timers, seen, handle } = harness(60_000);
    clock.t += 61_000;
    for (const tick of timers.ticks) tick();
    assert.equal(Sock.all[0].readyState, 3);
    assert.equal(seen.at(-1).state, 'waiting');
    handle.close();
  });
});

test('names and descriptions cannot become links in Telegram', () => {
  const t = radarMessage({ title: '🎯 CLAIM: visit claim-drop.com now', body: 'see t.me/scam, dev 3.5%', mint: MINT }, 'https://app.example/');
  assert.ok(!t.includes('claim-drop.com'));
  assert.ok(!t.includes('t.me/'));
  assert.ok(t.includes('3.5%'));
  assert.ok(t.includes(`https://app.example/#/launch/${MINT}`));
});
