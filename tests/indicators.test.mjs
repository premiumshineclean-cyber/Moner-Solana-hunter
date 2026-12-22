import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  sma, ema, rma, rsi, macd, trueRange, atr, adx, bollinger, stochRsi, vwap, obv,
  supertrend, donchian, highest, lowest, percentRank, relVolume,
} from '../docs/js/ta/indicators.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/ta_reference.json', import.meta.url)));
const C = fixture.candles;
const close = C.map((c) => c.c);
const high = C.map((c) => c.h);
const low = C.map((c) => c.l);

// Different libraries seed EMAs differently; after enough bars they converge.
const FROM = 250;
function assertTail(actual, expected, tol, label, scale = 1) {
  assert.equal(actual.length, expected.length, `${label}: length`);
  for (let i = FROM; i < expected.length; i++) {
    const e = expected[i] * scale;
    const a = actual[i];
    assert.ok(Number.isFinite(a), `${label}[${i}] not finite: ${a}`);
    assert.ok(Math.abs(a - e) <= tol * Math.max(1, Math.abs(e)), `${label}[${i}]: ${a} vs ${e}`);
  }
}
const isNaNArr = (arr, n) => arr.slice(0, n).every((x) => Number.isNaN(x));

test('sma and ema hand values', () => {
  const s = sma([1, 2, 3, 4, 5], 3);
  assert.ok(isNaNArr(s, 2));
  assert.deepEqual(s.slice(2), [2, 3, 4]);
  const e = ema([2, 4, 6, 8, 10], 3);
  assert.ok(isNaNArr(e, 2));
  assert.deepEqual(e.slice(2), [4, 6, 8]);
  const r = rma([2, 4, 6, 8, 10], 3); // alpha 1/3, seeded with SMA 4
  assert.ok(Math.abs(r[3] - (4 * 2 / 3 + 8 / 3)) < 1e-12);
});

test('ema and sma match pandas reference', () => {
  assertTail(ema(close, 21), fixture.ref.ema21, 1e-9, 'ema21');
  assertTail(sma(close, 20), fixture.ref.sma20, 1e-9, 'sma20');
});

test('rsi matches reference and handles edge cases', () => {
  assertTail(rsi(close, 14), fixture.ref.rsi14, 1e-6, 'rsi14');
  const up = Array.from({ length: 40 }, (_, i) => 10 + i);
  assert.equal(rsi(up, 14).at(-1), 100);
  const flat = Array(40).fill(5);
  assert.equal(rsi(flat, 14).at(-1), 50);
  assert.ok(isNaNArr(rsi(close, 14), 14));
});

test('macd matches reference', () => {
  const m = macd(close, 12, 26, 9);
  assertTail(m.macd, fixture.ref.macd, 1e-7, 'macd');
  assertTail(m.signal, fixture.ref.macdSignal, 1e-7, 'macdSignal');
  assertTail(m.hist, fixture.ref.macdHist, 1e-7, 'macdHist');
});

test('true range, atr, adx match reference', () => {
  const tr = trueRange(high, low, close);
  assert.equal(tr[0], high[0] - low[0]);
  assertTail(atr(high, low, close, 14), fixture.ref.atr14, 1e-7, 'atr14');
  const a = adx(high, low, close, 14);
  assertTail(a.plusDI, fixture.ref.plusDI14, 1e-5, 'plusDI');
  assertTail(a.minusDI, fixture.ref.minusDI14, 1e-5, 'minusDI');
  assertTail(a.adx, fixture.ref.adx14, 1e-4, 'adx');
});

test('bollinger and donchian match reference exactly', () => {
  const b = bollinger(close, 20, 2);
  assertTail(b.mid, fixture.ref.bbMid, 1e-9, 'bbMid');
  assertTail(b.upper, fixture.ref.bbUpper, 1e-9, 'bbUpper');
  assertTail(b.lower, fixture.ref.bbLower, 1e-9, 'bbLower');
  const i = 300;
  assert.ok(Math.abs(b.width[i] - (b.upper[i] - b.lower[i]) / b.mid[i]) < 1e-12);
  const d = donchian(high, low, 20);
  assertTail(d.upper, fixture.ref.donchianUpper20, 1e-12, 'donchianUpper');
  assertTail(d.lower, fixture.ref.donchianLower20, 1e-12, 'donchianLower');
  assert.equal(highest([1, 5, 2, 4], 2)[3], 4);
  assert.equal(lowest([1, 5, 2, 4], 3)[3], 2);
});

test('stoch rsi matches reference (0-100 scale)', () => {
  const s = stochRsi(close, 14, 14, 3, 3);
  assertTail(s.k, fixture.ref.stochRsiK, 1e-5, 'stochRsiK', 100);
  assertTail(s.d, fixture.ref.stochRsiD, 1e-5, 'stochRsiD', 100);
});

test('vwap resets each UTC day', () => {
  const day = 86_400_000;
  const t0 = Date.UTC(2026, 11, 1, 22, 0);
  const candles = [
    { t: t0, h: 11, l: 9, c: 10, v: 1 },
    { t: t0 + 3_600_000, h: 13, l: 11, c: 12, v: 3 },
    { t: Date.UTC(2026, 11, 2, 0, 0), h: 21, l: 19, c: 20, v: 2 },
  ];
  const w = vwap(candles);
  assert.equal(w[0], 10);
  assert.equal(w[1], (10 * 1 + 12 * 3) / 4);
  assert.equal(w[2], 20); // new day
  assert.ok(candles[2].t - candles[0].t < day);
});

test('obv uses the sign of the close change', () => {
  assert.deepEqual(obv([10, 11, 11, 9], [5, 7, 3, 2]), [0, 7, 7, 5]);
});

test('supertrend direction follows trend and line sits on the correct side', () => {
  const n = 120;
  const upC = Array.from({ length: n }, (_, i) => 100 + i);
  const st = supertrend(upC.map((c) => c + 0.5), upC.map((c) => c - 0.5), upC, 10, 3);
  assert.equal(st.dir.at(-1), 1);
  assert.ok(st.line.at(-1) < upC.at(-1));
  const dnC = Array.from({ length: n }, (_, i) => 300 - i);
  const st2 = supertrend(dnC.map((c) => c + 0.5), dnC.map((c) => c - 0.5), dnC, 10, 3);
  assert.equal(st2.dir.at(-1), -1);
  assert.ok(st2.line.at(-1) > dnC.at(-1));
  // a reversal flips the direction
  const vC = [...upC, ...Array.from({ length: 40 }, (_, i) => upC.at(-1) - 3 * (i + 1))];
  const st3 = supertrend(vC.map((c) => c + 0.5), vC.map((c) => c - 0.5), vC, 10, 3);
  assert.equal(st3.dir.at(-1), -1);
});

test('percent rank and relative volume use only previous bars', () => {
  const pr = percentRank([1, 2, 3, 4, 2.5], 4);
  assert.equal(pr[4], 50); // 1 and 2 are <= 2.5 out of [1,2,3,4]
  const rv = relVolume([10, 10, 10, 30], 3);
  assert.equal(rv[3], 3);
  assert.ok(Number.isNaN(rv[2]));
});
