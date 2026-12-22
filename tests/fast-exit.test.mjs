// Paper trades that sell when the price gets there: open trades are priced every
// few seconds, and a trade is opened at the price of that moment.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setFetch, relaxLimits, clearCache } from '../docs/js/data/http.js';
import { withPrices } from './helpers.mjs';
import { openSpot, stepSpot } from '../docs/js/engines/spotPaper.js';
import { createHunter, hunterLine } from '../monitor/hunter.mjs';

relaxLimits();
const SEC = 1000;
const T0 = 1_800_000_000_000;

// The price source, with `asked` counting the requests.
function market(prices) {
  const m = { prices, asked: 0, down: false };
  const answer = withPrices(prices);
  setFetch(async (url) => {
    m.asked += 1;
    return m.down ? new Response('{}', { status: 500 }) : answer(url);
  });
  clearCache();
  return m;
}

// A coin a scan judged at a price of 1, inside its entry zone.
const row = (mint, plan = {}) => ({
  mint, symbol: mint, name: mint, priceUsd: 1, screen: { level: 'passed' }, facts: null,
  plan: { stage: 'zone', slPct: 30, zone: { lo: 0.9, hi: 1.05 }, ...plan },
  judge: { score: 60, verdict: { key: 'enter' }, confidence: { pct: 80, level: 'high', missing: [], stale: [], conflicts: [], sources: [] }, explosive: { level: 'medium', why: [] }, points: {}, red: [], parts: [], limits: [] },
});

function server(rows, dir = null) {
  let t = T0;
  const said = [];
  const h = createHunter({ radar: null, dir, now: () => t, feeds: [], log: { warn() {}, info: (x) => said.push(x) } });
  h.onScan({ memes: { at: t, rows }, perps: { at: t, results: [] }, state: {} });
  const spot = () => h.snapshot().paper.spot;
  return { h, said, spot, go: (ms) => { t += ms; }, one: () => [...spot().open, ...spot().closed][0] };
}

test('a coin that falls between two minutes is sold within seconds', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fast-'));
  const m = market({ AAA: 1 });
  const w = server([row('AAA')], dir);
  await w.h.tick();
  assert.equal(w.one().entry, 1);
  w.go(5 * SEC);
  m.prices.AAA = 0.9;
  await w.h.priceTick();
  assert.deepEqual([w.one().status, w.one().last], ['open', 0.9], 'a price read now, not the one kept from before');
  w.go(5 * SEC);
  m.prices.AAA = 0.68;
  await w.h.priceTick();
  const sold = w.one();
  assert.deepEqual([sold.status, sold.exitReason, sold.exitPx, sold.exitAt], ['closed', 'stop', 0.68, T0 + 10 * SEC]);
  assert.equal(JSON.parse(readFileSync(join(dir, 'spot.json'), 'utf8')).trades[0].status, 'closed', 'on disk at once: a restart must not bring it back');
  assert.match(w.said.join('\n'), /AAA.*stop.*2\.0 points under/, 'the log says how far under the stop it sold');
  w.go(50 * SEC);
  m.prices.AAA = 0.4;
  await w.h.tick();
  assert.equal(w.one().exitPx, 0.68, 'the minute check does not sell it again');
  rmSync(dir, { recursive: true, force: true });
});

test('with nothing open, nothing is asked', async () => {
  const m = market({});
  const w = server([]);
  await w.h.priceTick();
  assert.equal(m.asked, 0);
});

test('a source that fails sells nothing and is asked less often', async () => {
  const m = market({ AAA: 1 });
  const w = server([row('AAA')]);
  await w.h.tick();
  m.down = true;
  const before = m.asked;
  w.go(5 * SEC);
  await w.h.priceTick();
  assert.equal(m.asked, before + 1, 'one try: the next check is seconds away');
  assert.equal(w.one().status, 'open');
  w.go(5 * SEC);
  await w.h.priceTick();
  assert.equal(m.asked, before + 1, 'it waits');
  w.go(5 * SEC);
  await w.h.priceTick();
  assert.equal(m.asked, before + 2, 'ten seconds after the failure');
  m.down = false;
  m.prices.AAA = 0.5;
  w.go(20 * SEC);
  await w.h.priceTick();
  assert.equal(w.one().status, 'closed');
  assert.match(hunterLine(w.h.snapshot()), /prices every 5 s: 1 read, 2 failed/);
});

test('a reading older than the last one changes nothing', () => {
  const t = stepSpot(openSpot({ kind: 'meme', mint: 'A', price: 1, at: T0 }), 1.2, T0 + 10 * SEC);
  assert.equal(stepSpot(t, 0.5, T0 + 5 * SEC), t);
  assert.equal(stepSpot(t, 0.5, T0 + 10 * SEC).status, 'closed');
});

test('a trade opens at the price of the moment, and only where the plan buys', async () => {
  const m = market({ NEAR: 1.03, RAN: 1.4, FELL: 0.7, NOZONE: 1.1, FAR: 1.2 });
  const w = server([row('NEAR'), row('RAN'), row('FELL'), row('UNREAD'), row('NOZONE', { zone: null }), row('FAR', { zone: null })]);
  const bought = () => w.spot().open.map((x) => [x.symbol, x.entry]).sort();
  await w.h.tick();
  assert.deepEqual(bought(), [['NEAR', 1.03], ['NOZONE', 1.1]], 'judged at 1 minutes ago: the ones that left, and the one with no price, are not bought');
  w.go(60 * SEC);
  m.prices.RAN = 1;
  await w.h.tick();
  assert.deepEqual(bought(), [['NEAR', 1.03], ['NOZONE', 1.1], ['RAN', 1]], 'one that comes back before the next scan is');
});
