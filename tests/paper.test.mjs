import { test } from 'node:test';
import assert from 'node:assert/strict';
import { paperFromPlan, stepPaper, paperStats, paperVerdict, advanceTrades, PAPER } from '../docs/js/engines/paper.js';

const NOW = 1_000_000_000_000;
const M5 = 300_000;
const H1 = 3_600_000;
const res = (plan = {}) => ({
  coin: 'BTC', tf: '1h', quality: 'medium',
  signal: { strategy: 's1', time: 7 },
  plan: { side: 'long', entry: 100, limitEntry: null, stop: 95, targets: [105, 110, 115], target: 110, leverage: 5, size: { qty: 2 }, ...plan },
  evals: { s1: { all: { n: 20, winRate: 50, expectancyR: 0.3 } } },
});
const start = Math.ceil(NOW / M5) * M5;
const bar = (k, l, h, c = (l + h) / 2) => ({ t: start + k * M5, o: c, h, l, c });

test('a market entry opens at once, a limit entry waits', () => {
  const m = paperFromPlan(res(), { now: NOW });
  assert.equal(m.status, 'open');
  assert.equal(m.filledAt, NOW);
  assert.equal(m.expiresAt, NOW + PAPER.maxBars * H1);
  assert.equal(m.cursor, start);
  assert.equal(m.id, 'BTC|s1|7');
  const l = paperFromPlan(res({ limitEntry: 99 }), { now: NOW });
  assert.equal(l.status, 'pending');
  assert.equal(l.entry, 99);
  assert.equal(l.pendingUntil, NOW + PAPER.pendingBars * H1);
});

test('target 1 moves the stop to entry, then a return to entry closes at breakeven', () => {
  let t = paperFromPlan(res(), { now: NOW });
  t = stepPaper(t, [bar(0, 99, 106)]);
  assert.equal(t.t1Done, true);
  assert.equal(t.curStop, 100);
  assert.equal(t.cursor, start + M5);
  t = stepPaper(t, [bar(0, 99, 106), bar(1, 99.5, 104)]);
  assert.equal(t.status, 'closed');
  assert.equal(t.reason, 'be');
  assert.ok(t.R < 0 && t.R > -0.1);
});

test('stop counts first when a bar touches both stop and target', () => {
  const t = stepPaper(paperFromPlan(res(), { now: NOW }), [bar(0, 94, 111)]);
  assert.equal(t.reason, 'sl');
  const fee = 0.00095 * (100 + 95);
  assert.ok(Math.abs(t.R - (-5 - fee) / 5) < 1e-12);
  assert.ok(Math.abs(t.pnlUsd - 2 * (-5 - fee)) < 1e-9);
});

test('the main target closes the trade with fees counted', () => {
  const t = stepPaper(paperFromPlan(res(), { now: NOW }), [bar(0, 99, 104), bar(1, 103, 110.5)]);
  assert.equal(t.reason, 'tp');
  assert.equal(t.exitPx, 110);
  assert.ok(Math.abs(t.R - (10 - 0.00095 * 210) / 5) < 1e-12);
});

test('a limit order fills, expires or is missed', () => {
  const fillThenStop = stepPaper(paperFromPlan(res({ limitEntry: 99 }), { now: NOW }), [bar(0, 94, 100)]);
  assert.equal(fillThenStop.reason, 'sl');
  const filled = stepPaper(paperFromPlan(res({ limitEntry: 99 }), { now: NOW }), [bar(0, 98.5, 100)]);
  assert.equal(filled.status, 'open');
  assert.equal(filled.expiresAt, start + PAPER.maxBars * H1);
  const missed = stepPaper(paperFromPlan(res({ limitEntry: 99 }), { now: NOW }), [bar(0, 99.5, 110)]);
  assert.equal(missed.status, 'missed');
  const late = Array.from({ length: 80 }, (_, k) => bar(k, 99.5, 101));
  assert.equal(stepPaper(paperFromPlan(res({ limitEntry: 99 }), { now: NOW }), late).status, 'expired');
});

test('the trade ends at the close after 48 signal bars', () => {
  const t0 = paperFromPlan(res(), { now: NOW });
  const n = Math.ceil((t0.expiresAt - start) / M5);
  const bars = Array.from({ length: n + 2 }, (_, k) => bar(k, 99, 101, 100.5));
  const t = stepPaper(t0, bars);
  assert.equal(t.reason, 'time');
  assert.equal(t.exitPx, 100.5);
});

test('applied bars are skipped and the live bar is never marked as applied', () => {
  let t = paperFromPlan(res(), { now: NOW });
  t = stepPaper(t, [bar(0, 99, 101)], { live: bar(1, 99, 101) });
  assert.equal(t.cursor, start + M5);
  t = stepPaper(t, [bar(0, 90, 101)]);
  assert.equal(t.status, 'open');
});

test('paperStats and the verdict compare live results with the backtest', () => {
  const closed = (R, k) => ({ ...paperFromPlan(res(), { now: NOW }), id: String(k), status: 'closed', R, pnlUsd: R * 10, exitAt: NOW + k });
  const trades = [...Array.from({ length: 6 }, (_, k) => closed(1, k)), ...Array.from({ length: 6 }, (_, k) => closed(-1, 10 + k))];
  const s = paperStats(trades);
  assert.equal(s.all.n, 12);
  assert.equal(s.all.expectancyR, 0);
  assert.ok(Math.abs(s.btExpectancyR - 0.3) < 1e-12);
  assert.equal(s.byStrategy[0].key, 's1');
  assert.equal(paperVerdict(s), 'losing');
  assert.equal(paperVerdict(paperStats(trades.slice(0, 3))), 'early');
});

test('advanceTrades fetches each coin once and walks every trade on it', async () => {
  const list = [
    paperFromPlan(res(), { now: NOW }),
    paperFromPlan({ ...res(), signal: { strategy: 's2', time: 8 } }, { now: NOW }),
    paperFromPlan({ ...res(), coin: 'ETH' }, { now: NOW }),
  ];
  const calls = [];
  const fetchCandles = async (coin, tf, bars) => { calls.push(coin + '|' + tf + '|' + (bars >= 3)); return { candles: [bar(0, 99, 111)], live: null }; };
  const changed = await advanceTrades(list, { now: start + 2 * M5, fetchCandles });
  assert.deepEqual(calls.sort(), ['BTC|5m|true', 'ETH|5m|true']);
  assert.equal(changed, 3);
  assert.ok(list.every((x) => x.status === 'closed' && x.reason === 'tp'));
});

test('a failed fetch leaves the trade for the next round', async () => {
  const list = [paperFromPlan(res(), { now: NOW })];
  const changed = await advanceTrades(list, { now: start + M5, fetchCandles: async () => { throw new Error('down'); } });
  assert.equal(changed, 0);
  assert.equal(list[0].status, 'open');
});
