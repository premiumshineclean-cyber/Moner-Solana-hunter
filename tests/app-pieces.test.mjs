// Tick rounding, watch alerts, the GitHub monitor's messages, and the
// integrity of the offline app shell.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { roundPx } from '../docs/js/ta/risk.js';
import { applyLive, perpPlan } from '../docs/js/engines/perps.js';
import { aggregate } from '../docs/js/ta/mtf.js';
import { evaluateWatch, newSignalEvents } from '../docs/js/monitor.js';
import { collectMessages, markSeen, appUrl } from '../monitor/scan.mjs';

const keys = (events) => events.map((e) => e.key);

test('prices are rounded to what Hyperliquid accepts', () => {
  assert.equal(roundPx(30356.123, 5), 30356);
  assert.equal(roundPx(123456.7, 5), 123457);
  assert.equal(roundPx(3456.789, 4), 3456.8);
  assert.equal(roundPx(149.4036, 2), 149.4);
  assert.equal(roundPx(0.1234567, 0), 0.12346);
  assert.equal(roundPx(0.0000123456, 0), 0.000012);
  assert.equal(roundPx(1.23456, 5), 1.2);
});

const perpWatch = (o = {}) => ({ id: 'w1', kind: 'perp', coin: 'BTC', side: 'long', label: 'BTC', entry: 100, stop: 95, targets: [105, 110, 115], ...o });

test('a watched long plan waits for its entry, then reports targets once and closes', () => {
  const w = perpWatch();
  assert.deepEqual(keys(evaluateWatch(w, 103)), []);
  assert.equal(w.entered, false);
  assert.deepEqual(keys(evaluateWatch(w, 100.5)), []);
  assert.deepEqual(keys(evaluateWatch(w, 99.8)), ['entry']);
  assert.deepEqual(keys(evaluateWatch(w, 99.8)), []);
  assert.deepEqual(keys(evaluateWatch(w, 111)), ['t0', 't1']);
  assert.deepEqual(keys(evaluateWatch(w, 116)), ['t2']);
  assert.equal(w.closed, true);
  assert.deepEqual(keys(evaluateWatch(w, 90)), []);
});

test('a drop through the entry to the stop reports both, then stays quiet', () => {
  const w = perpWatch();
  evaluateWatch(w, 103);
  assert.deepEqual(keys(evaluateWatch(w, 94)), ['entry', 'stop']);
  assert.equal(w.closed, true);
  assert.deepEqual(keys(evaluateWatch(w, 120)), []);
});

test('a run to the first target before the entry is a missed trade, not a win', () => {
  const w = perpWatch();
  evaluateWatch(w, 103);
  assert.deepEqual(keys(evaluateWatch(w, 106)), ['missed']);
  assert.deepEqual(keys(evaluateWatch(w, 100)), []);
});

test('short plans mirror the long logic', () => {
  const w = perpWatch({ side: 'short', stop: 105, targets: [95, 90] });
  evaluateWatch(w, 100.2);
  assert.equal(w.entered, true);
  assert.deepEqual(keys(evaluateWatch(w, 94)), ['t0']);
  assert.deepEqual(keys(evaluateWatch(w, 106)), ['stop']);
});

test('a meme watch enters on its zone, not before', () => {
  const w = { id: 'm1', kind: 'meme', mint: 'X', side: 'long', label: 'MEME', entry: 5.5e-5, zone: { lo: 5e-5, hi: 6e-5 }, stop: 4e-5, targets: [1.1e-4, 2.2e-4, 3.3e-4] };
  assert.deepEqual(keys(evaluateWatch(w, 8e-5)), []);
  assert.deepEqual(keys(evaluateWatch(w, 5.8e-5)), ['entry']);
  assert.deepEqual(keys(evaluateWatch(w, 3.9e-5)), ['stop']);
});

test('liquidation closer than the alert distance warns', () => {
  const w = perpWatch({ liq: 98 });
  assert.ok(keys(evaluateWatch(w, 99.5, { liqAlertPct: 2 })).includes('liq'));
});

test('new-signal notifications fire once per signal and skip weak or stale ones', () => {
  const seen = {};
  const mk = (coin, quality, status = 'valid') => ({ coin, quality, signal: { strategy: 'trend_pullback', side: 'long', time: 1, status }, plan: { entry: 1, stop: 0.9 } });
  const results = [mk('BTC', 'strong'), mk('ETH', 'weak'), mk('SOL', 'medium', 'missed')];
  assert.deepEqual(keys(newSignalEvents(results, seen)), ['BTC|trend_pullback|1']);
  assert.equal(newSignalEvents(results, seen).length, 0);
});

const perpResult = (o = {}) => ({
  coin: 'BTC',
  tf: '1h',
  quality: 'strong',
  signal: { strategy: 'trend_pullback', side: 'long', time: 1700000000000, status: 'valid' },
  plan: { side: 'long', entry: 100, limitEntry: null, stop: 98, stopPct: 2, targets: [102, 104, 106], safeLeverage: 12, leverage: 10, liq: 90.5 },
  evals: { trend_pullback: { all: { n: 20, winRate: 55, expectancyR: 0.4 } } },
  ...o,
});
const memeResult = (o = {}) => ({
  mint: 'Mint1', symbol: 'MEME', mcap: 250000, chg: { h1: 12 }, pairAddress: 'Pair1',
  screen: { level: 'passed', ar: { verdict: 'اجتازت الفحص الأمني' } },
  plan: { stage: 'zone', zone: { lo: 1e-5, hi: 2e-5 }, stop: 8e-6 },
  ...o,
});

test('monitor sends only new, good-enough signals and never repeats a delivered one', () => {
  const config = { minQuality: 'medium', memeLevels: ['passed', 'caution'] };
  const state = { seen: {} };
  const perps = { results: [perpResult(), perpResult({ coin: 'ETH', quality: 'weak' }), perpResult({ coin: 'SOL', signal: { strategy: 'trend_pullback', side: 'long', time: 1, status: 'missed' } })] };
  const memes = { rows: [memeResult(), memeResult({ mint: 'Rug', screen: { level: 'avoid', ar: { verdict: '-' } } }), memeResult({ mint: 'Wait', plan: { stage: 'wait', stop: 1 } })] };
  const now = Date.parse('2026-12-20T10:00:00Z');
  const items = collectMessages({ perps, memes, config, state, url: 'https://x.github.io/app/', now });
  assert.deepEqual(items.map((i) => i.key), ['perp|BTC|trend_pullback|1700000000000', 'meme|Mint1|2026-12-20']);
  assert.match(items[0].text, /https:\/\/x\.github\.io\/app\/#\/perp\/BTC/);
  assert.match(items[0].text, /ليست نصيحة مالية/);
  assert.match(items[1].text, /dexscreener\.com\/solana\/Pair1/);
  assert.equal(collectMessages({ perps, memes, config, state, url: '', now }).length, 2, 'nothing is marked until delivered');
  markSeen(state, items.map((i) => i.key), now);
  assert.equal(collectMessages({ perps, memes, config, state, url: '', now }).length, 0);
  markSeen(state, [], now + 5 * 86400000);
  assert.equal(Object.keys(state.seen).length, 0, 'old keys are dropped');
});

test('the app link points at the repository GitHub Pages site', () => {
  assert.equal(appUrl({ GITHUB_REPOSITORY: 'Owner/Repo-Name' }), 'https://owner.github.io/Repo-Name/');
  assert.equal(appUrl({ APP_URL: 'https://example.org/x' }), 'https://example.org/x/');
  assert.equal(appUrl({}), '');
});

const root = fileURLToPath(new URL('../docs/', import.meta.url));
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));

test('the offline shell lists every app file, and every listed file exists', () => {
  const sw = readFileSync(join(root, 'sw.js'), 'utf8');
  const start = sw.indexOf('const SHELL = [');
  const list = [...sw.slice(start, sw.indexOf('];', start)).matchAll(/'([^']+)'/g)].map((m) => m[1]);
  for (const p of list) if (p !== './') assert.ok(existsSync(join(root, p)), `sw.js caches a missing file: ${p}`);
  const appFiles = walk(root)
    .map((p) => relative(root, p).split('\\').join('/'))
    .filter((p) => /^(js|css|fonts|icons|vendor)\//.test(p) && !/\.txt$/.test(p));
  for (const p of appFiles) assert.ok(list.includes(p), `sw.js does not cache ${p}`);
});

test('page, manifest and icons fit together under the content security policy', () => {
  const page = readFileSync(join(root, 'index.html'), 'utf8');
  for (const m of page.matchAll(/(?:href|src)="([^"#:]+)"/g)) assert.ok(existsSync(join(root, m[1])), `index.html points at a missing ${m[1]}`);
  const man = JSON.parse(readFileSync(join(root, 'manifest.webmanifest'), 'utf8'));
  for (const i of man.icons) assert.ok(existsSync(join(root, i.src)), i.src);
  assert.equal(man.dir, 'rtl');
  assert.match(page, /Content-Security-Policy/);
  assert.doesNotMatch(page, /<script(?![^>]*\bsrc=)[^>]*>/, 'no inline scripts');
});

const sig = { side: 'long', price: 100, stop: 95, target: 110, targets: [105, 110, 115], status: 'valid' };

test('the forming candle and the live price can end a signal before it becomes a plan', () => {
  assert.equal(applyLive(sig, 96, { l: 94.9, h: 101 }).status, 'stopped');
  assert.equal(applyLive(sig, 94, null).status, 'stopped');
  assert.equal(applyLive(sig, 109, { l: 99, h: 110.5 }).status, 'target');
  assert.equal(applyLive(sig, 104, { l: 99, h: 104.5 }).status, 'missed');
  const ok = applyLive(sig, 101, { l: 99.5, h: 101.5 });
  assert.equal(ok.status, 'valid');
  assert.ok(Math.abs(ok.moveR - 0.2) < 1e-9);
  const short = { ...sig, side: 'short', stop: 105, target: 90 };
  assert.equal(applyLive(short, 104, { l: 99, h: 105.2 }).status, 'stopped');
  assert.equal(applyLive({ ...sig, status: 'stopped' }, 101, null).status, 'stopped', 'a closed signal stays closed');
});

test('no plan when the entry is not between the stop and the target', () => {
  const opts = { maxLeverage: 40, funding: 0, accountUsd: 1000, riskPct: 1, levCap: 20, feePct: 0.095 };
  assert.equal(perpPlan(sig, { ...opts, price: 94 }), null);
  assert.equal(perpPlan(sig, { ...opts, price: 111 }), null);
  const p = perpPlan(sig, { ...opts, price: 101 });
  assert.equal(p.side, 'long');
  assert.equal(p.size.side, 'long');
});

test('weekly candles start on Monday like the exchange', () => {
  const start = Date.parse('2026-12-16T00:00:00Z'); // a Wednesday
  const hourly = Array.from({ length: 24 * 10 }, (_, i) => ({ t: start + i * 3600000, o: 1, h: 1, l: 1, c: 1, v: 1 }));
  const weeks = aggregate(hourly, '1h', '1w');
  assert.equal(new Date(weeks[0].t).toISOString(), '2026-12-14T00:00:00.000Z');
  assert.equal(new Date(weeks[1].t).toISOString(), '2026-12-21T00:00:00.000Z');
});
