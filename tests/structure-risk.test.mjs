import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pivots, pivotsKnownAt, trendAt, levelsAt, fibRetracement } from '../docs/js/ta/structure.js';
import { aggregate, closedHtfIndex, intervalMs } from '../docs/js/ta/mtf.js';
import {
  mmrFromMaxLeverage, liquidationPrice, liqDistancePct, maxSafeLeverage, positionSize,
  fundingCost, rTargets,
} from '../docs/js/ta/risk.js';

const approx = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `${a} vs ${b}`);

test('pivots are confirmed only after the right-hand bars close', () => {
  const highs = [1, 2, 5, 3, 2, 1, 2, 3, 6, 4, 3, 2];
  const lows = highs.map((h) => h - 1);
  const p = pivots(highs, lows, 2, 2);
  assert.deepEqual(p.highs.map((x) => [x.i, x.price, x.confirmedAt]), [[2, 5, 4], [8, 6, 10]]);
  assert.deepEqual(pivotsKnownAt(p, 9).highs.map((x) => x.i), [2]);
  assert.deepEqual(pivotsKnownAt(p, 10).highs.map((x) => x.i), [2, 8]);
  assert.deepEqual(p.lows.map((x) => x.i), [5]);
});

test('trend from swing structure', () => {
  // higher highs and higher lows
  const up = [10, 12, 11, 14, 12, 16, 13, 18, 14, 20, 15, 22, 16];
  const p = pivots(up, up.map((x) => x - 0.5), 1, 1);
  assert.equal(trendAt(p, up.length - 1), 'up');
  const down = up.map((x) => 40 - x);
  const q = pivots(down, down.map((x) => x - 0.5), 1, 1);
  assert.equal(trendAt(q, down.length - 1), 'down');
});

test('levels cluster nearby pivots and split support / resistance', () => {
  const highs = [10, 12, 10, 9, 12.05, 9, 8, 11.98, 8, 7, 7, 7];
  const lows = highs.map((h) => h - 1);
  const p = pivots(highs, lows, 1, 1);
  const lv = levelsAt(p, highs.length - 1, 9, 0.2);
  assert.ok(lv.resistance.length >= 1);
  assert.ok(Math.abs(lv.resistance[0].price - 12) < 0.1);
  assert.ok(lv.resistance[0].touches >= 3);
  assert.ok(lv.support.every((s) => s.price < 9));
});

test('fibonacci retracement of an up swing', () => {
  const f = fibRetracement(100, 200, 'up');
  approx(f['0.5'], 150);
  approx(f['0.618'], 138.2);
  const d = fibRetracement(100, 200, 'down');
  approx(d['0.618'], 161.8);
});

test('aggregate 15m into 1h and map only closed higher-timeframe bars', () => {
  const base = Date.UTC(2026, 11, 20, 0, 0);
  const m15 = intervalMs('15m');
  const candles = Array.from({ length: 9 }, (_, i) => ({ t: base + i * m15, o: i, h: i + 1, l: i - 1, c: i + 0.5, v: 1 }));
  const h1 = aggregate(candles, '15m', '1h');
  assert.equal(h1.length, 3);
  assert.deepEqual([h1[0].o, h1[0].h, h1[0].l, h1[0].c, h1[0].v], [0, 4, -1, 3.5, 4]);
  assert.equal(h1[2].complete, false);
  // bar 3 closes exactly when the first hour closes; bar 2 does not
  assert.equal(closedHtfIndex(candles, '15m', h1, '1h')[2], -1);
  assert.equal(closedHtfIndex(candles, '15m', h1, '1h')[3], 0);
  assert.equal(closedHtfIndex(candles, '15m', h1, '1h')[8], 1);
});

test('liquidation price matches the Hyperliquid isolated formula', () => {
  const mmr = mmrFromMaxLeverage(40);
  approx(mmr, 0.0125);
  approx(liquidationPrice({ entry: 100000, leverage: 40, side: 'long', mmr }), 100000 * 0.975 / 0.9875);
  approx(liquidationPrice({ entry: 100000, leverage: 40, side: 'short', mmr }), 100000 * 1.025 / 1.0125);
  // generic doc formula: liq = price - side * margin_available / size / (1 - l * side)
  for (const [entry, lev, maxLev, sideName] of [[2.5, 3, 10, 'long'], [3150, 20, 25, 'short'], [61000, 7, 40, 'long']]) {
    const side = sideName === 'long' ? 1 : -1;
    const l = mmrFromMaxLeverage(maxLev);
    const size = 3;
    const marginAvailable = (entry * size) / lev - l * entry * size;
    const docLiq = entry - (side * marginAvailable) / size / (1 - l * side);
    approx(liquidationPrice({ entry, leverage: lev, side: sideName, mmr: l }), docLiq);
  }
  approx(liqDistancePct({ entry: 100, liq: 98.7 }), 1.3);
});

test('max safe leverage keeps liquidation at least 1.5x beyond the stop', () => {
  const mmr = 0.0125;
  const lev = maxSafeLeverage({ entry: 100, stop: 99, side: 'long', mmr, maxLeverage: 40 });
  assert.equal(lev, 36);
  const dist = (L) => (100 - liquidationPrice({ entry: 100, leverage: L, side: 'long', mmr })) / 100;
  assert.ok(dist(lev) >= 0.015);
  assert.ok(dist(lev + 1) < 0.015);
  assert.equal(maxSafeLeverage({ entry: 100, stop: 99.9, side: 'short', mmr, maxLeverage: 40 }), 40);
  assert.equal(maxSafeLeverage({ entry: 100, stop: 60, side: 'long', mmr, maxLeverage: 40 }), 1);
});

test('position size from risk, fees as share of margin, cap by balance', () => {
  const p = positionSize({ balance: 1000, riskPct: 1, entry: 100, stop: 99, leverage: 10, feePct: 0.095, maxLeverage: 40 });
  approx(p.riskUsd, 10);
  approx(p.qty, 10 / (1 + 0.00095 * 199));
  approx(p.margin, (p.qty * 100) / 10);
  approx(p.feeOnMarginPct, 1.9);
  assert.equal(p.cappedByBalance, false);
  assert.equal(p.safe, true);
  const c = positionSize({ balance: 100, riskPct: 5, entry: 100, stop: 99.9, leverage: 2, feePct: 0.095, maxLeverage: 40 });
  assert.equal(c.cappedByBalance, true);
  approx(c.margin, 100);
  assert.ok(c.riskUsd < 5);
  const danger = positionSize({ balance: 1000, riskPct: 1, entry: 100, stop: 98, leverage: 40, feePct: 0.095, maxLeverage: 40 });
  assert.equal(danger.safe, false);
  assert.ok(danger.liqBeforeStop);
});

test('funding cost sign and R targets', () => {
  approx(fundingCost({ notional: 10000, hourlyRate: 0.0000125, hours: 8, side: 'long' }), 1);
  approx(fundingCost({ notional: 10000, hourlyRate: 0.0000125, hours: 8, side: 'short' }), -1);
  assert.deepEqual(rTargets(100, 98, 'long', [1, 2, 3]), [102, 104, 106]);
  assert.deepEqual(rTargets(100, 101, 'short', [1, 2]), [99, 98]);
});
