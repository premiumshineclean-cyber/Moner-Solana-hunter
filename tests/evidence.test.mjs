import { test } from 'node:test';
import assert from 'node:assert/strict';
import { statsR, classifyQuality } from '../docs/js/ta/backtest.js';
import {
  pooledStats, btcRelation, btcSplit, btcModes, pickSignal, logReturns, pearson, signalClusters, riskBudget, statsFromRows,
} from '../docs/js/engines/evidence.js';
import { mergeCandles, loadHistory, packRows, unpackRows } from '../docs/js/data/candleStore.js';
import { strategyBoard, pausedIds, PAUSE } from '../docs/js/engines/scoreboard.js';
import { mulberry32 } from './helpers.mjs';

const rep = (pattern, times) => Array.from({ length: times }, () => pattern).flat();

test('stats report the spread of R and a t statistic', () => {
  const s = statsR([2, -1, 2, -1]);
  assert.ok(Math.abs(s.sdR - Math.sqrt(3)) < 1e-9);
  assert.ok(Math.abs(s.tStat - 0.5 / (Math.sqrt(3) / 2)) < 1e-9);
  assert.equal(statsR([1]).tStat, 0);
  assert.equal(statsR([]).n, 0);
});

test('grading needs enough trades: a handful of winners is not evidence', () => {
  const eight = statsR(rep([2, -1], 4));
  assert.equal(classifyQuality({ all: eight, oos: eight }), 'weak');
  const twelve = statsR(rep([2, -1], 6));
  assert.equal(classifyQuality({ all: twelve, oos: twelve }), 'weak', 'local sample too small on its own');
  const pooledGood = statsR(rep([2, -1], 75));
  assert.equal(classifyQuality({ all: twelve, oos: twelve, pooled: pooledGood }), 'medium', 'proven across markets');
});

test('strong needs a solid sample, a t statistic of 2 and a recent edge; cross-market losses cap it', () => {
  const forty = statsR(rep([2, -1], 20));
  const recent = statsR(rep([2, -1], 5));
  assert.ok(forty.tStat >= 2);
  assert.equal(classifyQuality({ all: forty, oos: recent }), 'strong');
  const pooledBad = statsR(rep([1, -1.2], 60));
  assert.equal(classifyQuality({ all: forty, oos: recent, pooled: pooledBad }), 'medium');
  assert.equal(classifyQuality({ all: forty, oos: recent, consistency: { verdict: 'patchy', covered: 4, positive: 2 } }), 'medium');
  const thinEdge = statsR(rep([1.1, -1], 20));
  assert.equal(classifyQuality({ all: thinEdge, oos: thinEdge }), 'weak');
  assert.equal(classifyQuality({ all: thinEdge, oos: thinEdge, pooled: statsR(rep([2, -1], 75)) }), 'medium');
});

test('pooled stats add up every market and honour an exclusion', () => {
  const results = [
    { coin: 'A', evals: { x: { tr: [[1, 1, 10, 300], [-1, 1, 20, 310]] } } },
    { coin: 'B', evals: { x: { tr: [[2, -1, 10, 400]] }, y: { tr: [] } } },
    { coin: 'C', error: 'no data' },
  ];
  const p = pooledStats(results);
  assert.equal(p.x.n, 3);
  assert.equal(p.x.totalR, 2);
  assert.equal(p.y.n, 0);
  assert.equal(pooledStats(results, { exclude: (r, id, row) => row[0] < 0 }).x.n, 2);
});

test('trading against Bitcoin is judged on the trades themselves', () => {
  assert.equal(btcRelation(1, 1), 'with');
  assert.equal(btcRelation(1, -1), 'against');
  assert.equal(btcRelation(-1, 0), 'neutral');
  const bias = new Map([[100, -1], [200, 1]]);
  const rows = [...rep([[-0.2, 1, 100, 1]], 35), ...rep([[0.5, 1, 200, 2]], 40)];
  const results = [
    { coin: 'BTC', evals: { x: { tr: [[5, 1, 100, 1]] } } },
    { coin: 'ETH', evals: { x: { tr: rows } } },
  ];
  const split = btcSplit(results, bias);
  assert.equal(split.byStrategy.x.against.n, 35, 'BTC itself is left out');
  assert.equal(split.byStrategy.x.with.n, 40);
  assert.equal(btcModes(split).byStrategy.x.mode, 'block');
  const few = btcSplit([{ coin: 'ETH', evals: { x: { tr: rows.slice(25) } } }], bias);
  assert.equal(btcModes(few).byStrategy.x.mode, 'warn', '10 against trades are too few');
  const good = btcSplit([{ coin: 'ETH', evals: { x: { tr: rep([[0.4, -1, 200, 1]], 30) } } }], bias);
  assert.equal(btcModes(good).byStrategy.x.mode, 'allow');
});

test('rows rebuild the stats of a strategy without its filtered trades', () => {
  const rows = [...rep([[1, 1, 0, 300]], 10), ...rep([[-1, 1, 0, 900]], 5)];
  const s = statsFromRows(rows, { start: 250, end: 1000, split: 800 });
  assert.equal(s.all.n, 15);
  assert.equal(s.oos.n, 5);
  assert.equal(s.consistency.covered, 2);
});

test('the active signal is the most recent among the allowed strategies', () => {
  const c = {
    a: { strategy: 'a', index: 10, strength: 1, side: 'long' },
    b: { strategy: 'b', index: 12, strength: 0.5, side: 'long' },
    c: { strategy: 'c', index: 12, strength: 0.9, side: 'long' },
    d: null,
  };
  const all = pickSignal(c);
  assert.equal(all.strategy, 'c');
  assert.deepEqual(all.agreeing, ['c', 'b']);
  const noC = pickSignal(c, (id) => id !== 'c');
  assert.equal(noC.strategy, 'b');
  assert.equal(pickSignal(c, () => false), null);
});

test('correlated signals on the same side are one bet', () => {
  assert.ok(Math.abs(pearson([1, 2, 3, 4], [2, 4, 6, 8]) - 1) < 1e-12);
  assert.ok(Math.abs(pearson([1, 2, 3, 4], [4, 3, 2, 1]) + 1) < 1e-12);
  assert.equal(pearson([1, 1, 1], [1, 2, 3]), null);
  const rand = mulberry32(3);
  const walk = (k) => { const out = [100]; for (let i = 0; i < 220; i++) out.push(out[out.length - 1] * Math.exp((rand() - 0.5) * 0.02 * k)); return out; };
  const x = walk(1);
  const noise = walk(1);
  const mk = (coin, side, closes, quality, exp) => ({
    coin, quality, lastClose: 1, recent: closes, plan: {}, signal: { status: 'valid', side, strategy: 's' }, evals: { s: { all: { expectancyR: exp } } },
  });
  const results = [
    mk('A', 'long', x, 'medium', 0.2),
    mk('B', 'long', x.map((v) => v * 2), 'strong', 0.3),
    mk('C', 'long', noise, 'medium', 0.5),
    mk('D', 'short', x, 'medium', 0.2),
  ];
  assert.ok(Math.abs(logReturns([100, 110])[0] - Math.log(1.1)) < 1e-12);
  const cl = signalClusters(results);
  assert.equal(cl.length, 1);
  assert.deepEqual(cl[0].members, ['B', 'A'], 'best first');
  assert.equal(cl[0].pick, 'B');
  assert.ok(cl[0].corr > 0.99);
  const budget = riskBudget({ results, clusters: cl, riskPct: 1, maxOpenRiskPct: 3 });
  assert.deepEqual(budget, { signals: 4, independent: 3, totalIfAll: 4, cap: 3, overCap: true, maxPositions: 3 });
});

test('candles merge by time and the newest copy wins', () => {
  const row = (t, c) => ({ t, T: t + 9, o: c, h: c, l: c, c, v: 1, n: 1 });
  const merged = mergeCandles([row(0, 1), row(10, 1), row(20, 1)], [row(20, 2), row(30, 3)], 3);
  assert.deepEqual(merged.map((r) => [r.t, r.c]), [[10, 1], [20, 2], [30, 3]]);
  const packed = packRows([row(0, 1)]);
  assert.deepEqual(unpackRows(packed), [row(0, 1)]);
});

test('history downloads in full once, then only the new candles', async () => {
  const ms = 3_600_000;
  const t0 = Date.UTC(2026, 0, 1);
  const bar = (t) => ({ t, T: t + ms - 1, o: 1, h: 1, l: 1, c: 1, v: 1, n: 1 });
  const mem = new Map();
  const store = { get: async (k) => mem.get(k) ?? null, put: async (k, v) => { mem.set(k, v); } };
  const calls = [];
  const fetchFn = async (coin, tf, count) => {
    calls.push(count);
    const end = Math.floor(now / ms) * ms;
    const rows = [];
    for (let k = Math.min(count, 600); k >= 1; k--) rows.push(bar(end - k * ms));
    return { candles: rows, live: bar(end) };
  };
  let now = t0 + 600 * ms + 5;
  const a = await loadHistory({ coin: 'X', tf: '1h', bars: 500, fetchFn, now, store });
  assert.equal(a.candles.length, 500);
  assert.deepEqual(calls, [500]);
  now += 3 * ms;
  const b = await loadHistory({ coin: 'X', tf: '1h', bars: 500, fetchFn, now, store });
  assert.ok(calls[1] <= 6, `incremental fetch asked for ${calls[1]}`);
  assert.equal(b.candles.length, 500);
  assert.equal(b.candles[b.candles.length - 1].t, Math.floor(now / ms) * ms - ms);
  now += 900 * ms;
  await loadHistory({ coin: 'X', tf: '1h', bars: 500, fetchFn, now, store });
  assert.equal(calls[2], 500, 'a long gap downloads everything again');
  const young = new Map();
  const yStore = { get: async (k) => young.get(k) ?? null, put: async (k, v) => { young.set(k, v); } };
  const shortFetch = async (coin, tf, count) => {
    calls.push(count);
    const end = Math.floor(now / ms) * ms;
    return { candles: Array.from({ length: Math.min(count, 50) }, (_, k) => bar(end - (Math.min(count, 50) - k) * ms)), live: null };
  };
  await loadHistory({ coin: 'Y', tf: '1h', bars: 500, fetchFn: shortFetch, now, store: yStore });
  now += ms;
  const before = calls.length;
  await loadHistory({ coin: 'Y', tf: '1h', bars: 500, fetchFn: shortFetch, now, store: yStore });
  assert.ok(calls[before] < 10, 'a young market with all its history is updated, not downloaded again');
});

test('a strategy that keeps losing on paper is paused until the user says otherwise', () => {
  const closed = (strategy, R) => ({ strategy, status: 'closed', R });
  const paper = [
    ...rep([closed('trend_pullback', -1), closed('trend_pullback', 0.5)], PAUSE.minTrades / 2),
    ...rep([closed('squeeze_breakout', -1)], 5),
    { strategy: 'squeeze_breakout', status: 'expired', R: null },
  ];
  const board = strategyBoard({ paper, pooled: { trend_pullback: statsR([1, -0.5]) } });
  const tp = board.find((b) => b.id === 'trend_pullback');
  assert.equal(tp.live.n, PAUSE.minTrades);
  assert.equal(tp.status, 'paused');
  assert.equal(tp.bt.n, 2);
  assert.equal(board.find((b) => b.id === 'squeeze_breakout').status, 'active', 'five trades prove nothing yet');
  assert.deepEqual([...pausedIds(board)], ['trend_pullback']);
  const forced = strategyBoard({ paper, overrides: { trend_pullback: 'on', range_reversion: 'off' } });
  assert.equal(forced.find((b) => b.id === 'trend_pullback').status, 'forced');
  assert.deepEqual([...pausedIds(forced)], ['range_reversion']);
});
