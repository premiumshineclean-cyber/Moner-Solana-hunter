import { test } from 'node:test';
import assert from 'node:assert/strict';
import { folds, mulberry32, monteCarlo, robustness } from '../docs/js/ta/robust.js';

const tr = (entryIndex, R) => ({ entryIndex, R, bars: 1 });

test('folds split the tested bars into equal windows and cover every trade once', () => {
  const trades = [tr(100, 1), tr(149, -1), tr(150, 2), tr(260, 1), tr(399, -0.5)];
  const f = folds(trades, 100, 400, 4);
  assert.deepEqual(f.map((x) => [x.from, x.to]), [[100, 175], [175, 250], [250, 325], [325, 400]]);
  assert.deepEqual(f.map((x) => x.n), [3, 0, 1, 1]);
  assert.equal(f.reduce((s, x) => s + x.n, 0), trades.length);
});

test('the random source is seeded and stays in [0, 1)', () => {
  const a = mulberry32(42);
  const b = mulberry32(42);
  const xs = Array.from({ length: 1000 }, () => a());
  assert.deepEqual(xs.slice(0, 5), Array.from({ length: 5 }, () => b()));
  assert.ok(xs.every((x) => x >= 0 && x < 1));
});

test('Monte Carlo is reproducible and its percentiles are ordered', () => {
  const rs = [1.8, -1, -1, 2.1, -1, 0.4, -1, 1.9, -1, 2];
  const a = monteCarlo(rs, { runs: 500, seed: 3 });
  const b = monteCarlo(rs, { runs: 500, seed: 3 });
  assert.deepEqual(a, b);
  assert.ok(a.totalR.p5 <= a.totalR.p50 && a.totalR.p50 <= a.totalR.p95);
  assert.ok(a.maxDdPct.p50 <= a.maxDdPct.p95);
  assert.ok(a.probLoss > 0 && a.probLoss < 100);
});

test('all winning trades give no loss and no drawdown', () => {
  const m = monteCarlo([1, 0.5, 2], { runs: 200, riskPct: 2 });
  assert.equal(m.probLoss, 0);
  assert.equal(m.maxDdPct.p95, 0);
  assert.equal(m.probRuin, 0);
});

test('a certain loss of 1R at 10% risk compounds to the expected balance', () => {
  const m = monteCarlo([-1], { runs: 10, riskPct: 10, n: 5 });
  const expected = (0.9 ** 5 - 1) * 100;
  assert.ok(Math.abs(m.finalPct.p50 - expected) < 1e-9);
  assert.ok(Math.abs(m.maxDdPct.p50 - (1 - 0.9 ** 5) * 100) < 1e-9);
  assert.equal(m.probRuin, 0);
});

test('robustness names steady, patchy and thin histories', () => {
  const steady = [tr(10, 1), tr(30, 1), tr(60, 1), tr(80, -0.5), tr(90, 1)];
  assert.equal(robustness({ trades: steady }, { from: 0, to: 100, runs: 50 }).verdict, 'steady');
  const patchy = [tr(10, 3), tr(30, -1), tr(60, -1), tr(80, -1), tr(90, -1)];
  assert.equal(robustness({ trades: patchy }, { from: 0, to: 100, runs: 50 }).verdict, 'patchy');
  assert.equal(robustness({ trades: [tr(10, 1)] }, { from: 0, to: 100 }).verdict, 'thin');
  assert.equal(robustness({ trades: [tr(10, 1)] }, { from: 0, to: 100 }).mc, null);
});

test('an edge that lives in one stretch of the history is downgraded', async () => {
  const { classifyQuality, statsR } = await import('../docs/js/ta/backtest.js');
  const rep = (p, k) => Array.from({ length: k }, () => p).flat();
  const all = statsR(rep([2, -1], 20));
  const oos = statsR(rep([2, -1], 5));
  assert.equal(classifyQuality({ all, oos }), 'strong');
  assert.equal(classifyQuality({ all, oos, consistency: { verdict: 'patchy', positive: 2, covered: 4 } }), 'medium');
  assert.equal(classifyQuality({ all, oos, consistency: { verdict: 'mostly', positive: 3, covered: 4 } }), 'strong');
  const med = statsR(rep([1.5, -1], 16));
  assert.equal(classifyQuality({ all: med, oos }), 'medium');
  assert.equal(classifyQuality({ all: med, oos, consistency: { verdict: 'patchy', positive: 1, covered: 4 } }), 'weak');
  assert.equal(classifyQuality({ all: med, oos, consistency: { verdict: 'patchy', positive: 2, covered: 4 } }), 'medium');
});

test('consistency counts the quarters of the history that made money', async () => {
  const { consistency } = await import('../docs/js/ta/backtest.js');
  const tr = (entryIndex, R) => ({ entryIndex, R, bars: 1 });
  const c = consistency([tr(0, 1), tr(30, -1), tr(60, 1), tr(90, 1)], 0, 100);
  assert.deepEqual([c.covered, c.positive, c.verdict], [4, 3, 'mostly']);
  assert.equal(consistency([tr(0, 1), tr(1, 1)], 0, 100).verdict, 'thin');
});
