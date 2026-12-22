import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildContext, STRATEGIES, evaluateAt, activeSignal } from '../docs/js/ta/strategies.js';
import { backtest, stats, statsR, classifyQuality } from '../docs/js/ta/backtest.js';
import { syntheticCandles, mulberry32 } from './helpers.mjs';

const candles = syntheticCandles(2200, { seed: 11 });
const ctx = buildContext(candles, '15m');

test('every strategy fires on a long synthetic series and signals are well formed', () => {
  for (const s of STRATEGIES) {
    const sigs = [];
    for (let i = 260; i < ctx.n; i++) {
      const sig = s.fn(ctx, i);
      if (sig) sigs.push(sig);
    }
    assert.ok(sigs.length > 0, `${s.id} never fired`);
    for (const sig of sigs) {
      assert.ok(['long', 'short'].includes(sig.side));
      const dir = sig.side === 'long' ? 1 : -1;
      assert.ok((sig.price - sig.stop) * dir > 0, `${s.id}: stop on wrong side`);
      assert.ok((sig.target - sig.price) * dir > 0, `${s.id}: target on wrong side`);
      assert.equal(sig.targets.length, 3);
      assert.ok(sig.reasons.length >= 2);
      assert.ok(sig.strength >= 0 && sig.strength <= 100);
    }
  }
});

test('signals at bar i are identical when future bars do not exist (no look-ahead)', () => {
  for (let cut = 400; cut < candles.length; cut += 37) {
    const truncated = buildContext(candles.slice(0, cut + 1), '15m');
    for (const s of STRATEGIES) {
      const full = s.fn(ctx, cut);
      const part = s.fn(truncated, cut);
      assert.deepEqual(part, full, `${s.id} at ${cut}`);
    }
  }
});

test('backtest trades closed before a cut ignore what happens after it', () => {
  const cut = 1500;
  const rand = mulberry32(99);
  const altered = candles.map((c, i) => {
    if (i <= cut) return c;
    const k = 1 + (rand() - 0.5) * 0.2;
    return { ...c, o: c.o * k, h: c.h * k * 1.01, l: c.l * k * 0.99, c: c.c * k };
  });
  const ctxB = buildContext(altered, '15m');
  for (const s of STRATEGIES) {
    const a = backtest(ctx, s.fn).trades.filter((t) => t.exitIndex <= cut);
    const b = backtest(ctxB, s.fn).trades.filter((t) => t.exitIndex <= cut);
    assert.deepEqual(b, a, s.id);
  }
});

// Minimal context to test the execution rules in isolation.
function bars(rows) {
  const c = { n: rows.length, o: [], h: [], l: [], c: [] };
  for (const [o, h, l, cl] of rows) { c.o.push(o); c.h.push(h); c.l.push(l); c.c.push(cl); }
  c.candles = rows.map((r, i) => ({ t: i }));
  return c;
}
const signalAt = (idx, sig) => (_ctx, i) => (i === idx ? { strategy: 'x', side: 'long', ...sig } : null);

test('entry at next open, stop first when stop and target share a bar, fees cost R', () => {
  const b = bars([
    [100, 101, 99, 100], [100, 101, 99, 100], // signal on bar 1
    [100, 105, 97, 101], // bar 2: entry 100, hits both 98 stop and 104 target -> stop
    [101, 102, 100, 101],
  ]);
  const r = backtest(b, signalAt(1, { stop: 98, target: 104 }), { startIndex: 0, feePct: 0, slipPct: 0 });
  assert.equal(r.trades.length, 1);
  const t = r.trades[0];
  assert.equal(t.entryIndex, 2);
  assert.equal(t.entry, 100);
  assert.equal(t.reason, 'sl');
  assert.equal(t.R, -1);
  const withFees = backtest(b, signalAt(1, { stop: 98, target: 104 }), { startIndex: 0, feePct: 0.1, slipPct: 0 });
  assert.ok(withFees.trades[0].R < -1);
});

test('target exit, gap through stop, skip when open is already past the stop, time exit', () => {
  const tp = bars([[100, 100, 100, 100], [100, 100, 100, 100], [100, 103, 99, 102], [102, 105, 101, 104]]);
  const r1 = backtest(tp, signalAt(1, { stop: 98, target: 104 }), { startIndex: 0, feePct: 0, slipPct: 0 });
  assert.equal(r1.trades[0].reason, 'tp');
  assert.equal(r1.trades[0].R, 2);

  const gap = bars([[100, 100, 100, 100], [100, 100, 100, 100], [100, 101, 99, 100], [95, 96, 94, 95]]);
  const r2 = backtest(gap, signalAt(1, { stop: 98, target: 110 }), { startIndex: 0, feePct: 0, slipPct: 0 });
  assert.equal(r2.trades[0].exit, 95); // filled at the gap open, worse than the stop
  assert.equal(r2.trades[0].R, -2.5);

  const past = bars([[100, 100, 100, 100], [100, 100, 100, 100], [97, 98, 96, 97], [97, 98, 96, 97]]);
  const r3 = backtest(past, signalAt(1, { stop: 98, target: 104 }), { startIndex: 0, feePct: 0, slipPct: 0 });
  assert.equal(r3.trades.length, 0);

  const flat = bars(Array.from({ length: 10 }, () => [100, 100.5, 99.5, 100]));
  const r4 = backtest(flat, signalAt(1, { stop: 98, target: 104 }), { startIndex: 0, feePct: 0, slipPct: 0, maxBars: 3 });
  assert.equal(r4.trades[0].reason, 'time');
  assert.equal(r4.trades[0].exitIndex, 4);
});

test('a trade still open at the end of data is reported as open, not counted', () => {
  const b = bars([[100, 100, 100, 100], [100, 100, 100, 100], [100, 101, 99, 100], [100, 101, 99, 100]]);
  const r = backtest(b, signalAt(1, { stop: 95, target: 110 }), { startIndex: 0, feePct: 0, slipPct: 0, maxBars: 48 });
  assert.equal(r.trades.length, 0);
  assert.equal(r.open.entryIndex, 2);
});

test('stats and quality classification', () => {
  const tr = [1, -1, 2, -1, 2, 2, -1, 2].map((R, i) => ({ R, entryIndex: i * 10, exitIndex: i * 10 + 5 }));
  const s = stats(tr);
  assert.equal(s.n, 8);
  assert.equal(s.winRate, 62.5);
  assert.equal(s.totalR, 6);
  assert.equal(s.expectancyR, 0.75);
  assert.equal(s.profitFactor, 3);
  assert.equal(s.maxDrawdownR, 1);
  assert.equal(stats([]).n, 0);
  assert.ok(s.tStat > 1 && s.sdR > 0);
  const rep = (p, k) => Array.from({ length: k }, () => p).flat();
  assert.equal(classifyQuality({ all: statsR(rep([2, -1], 20)), oos: statsR(rep([2, -1], 5)) }), 'strong');
  assert.equal(classifyQuality({ all: statsR(rep([1.5, -1], 16)), oos: statsR([-1]) }), 'medium', 'a losing recent stretch stops strong only');
  assert.equal(classifyQuality({ all: statsR(rep([1, -1.2], 15)), oos: statsR(rep([2, -1], 4)) }), 'weak');
  assert.equal(classifyQuality({ all: s, oos: statsR([1]) }), 'weak', 'eight trades are not evidence on their own');
});

test('active signal: recent, still valid, not run away', () => {
  const a = activeSignal(ctx, ctx.n - 1, { lookback: 400 });
  if (a) {
    assert.ok(a.barsAgo >= 0 && a.barsAgo <= 400);
    assert.ok(['valid', 'stopped', 'target', 'missed'].includes(a.status));
  }
  const ev = evaluateAt(ctx, ctx.n - 1);
  assert.ok(Array.isArray(ev));
});
