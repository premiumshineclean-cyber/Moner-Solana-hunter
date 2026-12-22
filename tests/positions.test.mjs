import { test } from 'node:test';
import assert from 'node:assert/strict';
import { protection, swingStop, advise, roundTrips, tradeStats, lessons, periodResult, lossLimitHit } from '../docs/js/engines/positions.js';

const long = { coin: 'BTC', side: 'long', size: 0.1, entryPx: 100, liquidationPx: 80, leverage: 5, positionValue: 1000, unrealizedPnl: 0 };
const order = (o) => ({ coin: 'BTC', side: 'sell', limitPx: NaN, sz: 0.1, isTrigger: false, triggerPx: NaN, orderType: 'Limit', reduceOnly: true, isPositionTpsl: false, ...o });
const bars = (lows, highs) => lows.map((l, i) => ({ l, h: highs[i], o: l, c: highs[i] }));
const quiet = { atrPct: 1, trend: { base: 1, mid: 1, high: 1, highTf: '1d' }, signal: null, quality: null };

test('protection finds the stop that triggers first and the take profits', () => {
  const orders = [
    order({ isTrigger: true, triggerPx: 95, orderType: 'Stop Market' }),
    order({ isTrigger: true, triggerPx: 97, orderType: 'Stop Market', sz: 0.05 }),
    order({ isTrigger: true, triggerPx: 120, orderType: 'Take Profit Market' }),
    order({ limitPx: 110 }),
    order({ coin: 'ETH', isTrigger: true, triggerPx: 1, orderType: 'Stop Market' }),
    order({ side: 'buy', reduceOnly: false, limitPx: 90 }),
  ];
  const p = protection(long, orders, 100);
  assert.equal(p.stopPx, 97);
  assert.equal(p.stopCoverage, 1);
  assert.deepEqual(p.takeProfits.map((t) => t.px), [110, 120]);
});

test('a position TP/SL with size 0 covers the whole position', () => {
  const p = protection(long, [order({ isTrigger: true, triggerPx: 95, orderType: 'Stop Market', sz: 0, isPositionTpsl: true })], 100);
  assert.equal(p.stopCoverage, 1);
});

test('swingStop sits beyond the recent extreme with a quarter ATR of room', () => {
  const c = bars([99, 97, 98], [101, 102, 103]);
  assert.equal(swingStop(c, 'long', 4), 97 - 1);
  assert.equal(swingStop(c, 'short', 4), 103 + 1);
});

test('no stop is danger and proposes the swing stop', () => {
  const a = advise({ position: long, markPx: 100, orders: [], analysis: quiet, candles: bars([96, 95, 97], [101, 100, 102]) });
  assert.equal(a.level, 'danger');
  assert.equal(a.items[0].code, 'no-stop');
  assert.equal(a.items[0].px, 95 - 0.25);
});

test('a stop beyond liquidation and a liquidation 1.5 ATR away are danger', () => {
  const p = { ...long, liquidationPx: 98.5 };
  const a = advise({ position: p, markPx: 100, orders: [order({ isTrigger: true, triggerPx: 97, orderType: 'Stop Market' })], analysis: quiet });
  const codes = a.items.map((x) => x.code);
  assert.ok(codes.includes('stop-beyond-liq'));
  assert.ok(codes.includes('liq-near'));
  assert.equal(a.level, 'danger');
});

test('1R in profit asks to move the stop to entry, 2R to take half', () => {
  const stop = [order({ isTrigger: true, triggerPx: 95, orderType: 'Stop Market' })];
  const one = advise({ position: long, markPx: 105.5, orders: stop, analysis: quiet });
  assert.equal(one.level, 'protect');
  assert.equal(one.items[0].code, 'move-be');
  assert.ok(Math.abs(one.R - 1.1) < 1e-9);
  const two = advise({ position: long, markPx: 111, orders: stop, analysis: quiet });
  assert.equal(two.items[0].code, 'take-partial');
  assert.equal(two.items[0].px, 105);
  const locked = advise({ position: long, markPx: 111, orders: [order({ isTrigger: true, triggerPx: 106, orderType: 'Stop Market' })], analysis: quiet });
  assert.equal(locked.level, 'hold');
});

test('an opposite signal with the highest timeframe against means exit', () => {
  const analysis = { atrPct: 1, quality: 'medium', trend: { base: -1, mid: -1, high: -1, highTf: '1d' }, signal: { side: 'short', status: 'valid', strategy: 'x' } };
  const a = advise({ position: long, markPx: 100, orders: [order({ isTrigger: true, triggerPx: 95, orderType: 'Stop Market' })], analysis });
  assert.equal(a.level, 'exit');
  assert.equal(a.items[0].code, 'exit-signal');
});

test('a clean position with a stop is hold', () => {
  const a = advise({ position: long, markPx: 101, orders: [order({ isTrigger: true, triggerPx: 95, orderType: 'Stop Market' })], analysis: quiet, funding: 0.00001 });
  assert.equal(a.level, 'hold');
  assert.equal(a.items.length, 0);
});

const fill = (o) => ({ coin: 'ETH', px: 100, sz: 1, side: 'buy', time: 1, startPosition: 0, closedPnl: 0, fee: 0.1, builderFee: 0, tid: o.time, ...o });

test('roundTrips rebuilds a long trade from two buys and one sell', () => {
  const { closed, open } = roundTrips([
    fill({ time: 1, px: 100 }),
    fill({ time: 2, px: 110, startPosition: 1 }),
    fill({ time: 3, px: 120, sz: 2, side: 'sell', startPosition: 2, closedPnl: 30 }),
  ]);
  assert.equal(open.length, 0);
  assert.equal(closed.length, 1);
  const t = closed[0];
  assert.equal(t.side, 'long');
  assert.equal(t.entryPx, 105);
  assert.equal(t.exitPx, 120);
  assert.ok(Math.abs(t.net - (30 - 0.3)) < 1e-9);
  assert.equal(t.partial, false);
});

test('a flip closes one trip and opens the next', () => {
  const { closed, open } = roundTrips([
    fill({ time: 1, px: 100 }),
    fill({ time: 2, px: 90, sz: 3, side: 'sell', startPosition: 1, closedPnl: -10, fee: 0.3 }),
  ]);
  assert.equal(closed.length, 1);
  assert.ok(Math.abs(closed[0].net - (-10 - 0.1 - 0.1)) < 1e-9);
  assert.equal(open.length, 1);
  assert.equal(open[0].side, 'short');
  assert.equal(open[0].entryQty, 2);
});

test('history that starts mid-position gives a partial trip', () => {
  const { closed } = roundTrips([fill({ time: 5, side: 'sell', startPosition: 2, sz: 2, closedPnl: 4 })]);
  assert.equal(closed[0].partial, true);
  assert.equal(closed[0].side, 'long');
});

test('tradeStats and lessons read the user\'s own numbers', () => {
  const now = 10 * 86400000;
  const t = (coin, net, side = 'long', fees = 1) => ({ coin, side, net, fees, pnl: net + fees, openTime: now - 3600000, closeTime: now - 1000, partial: false });
  const trips = [t('SOL', -10), t('SOL', -12), t('SOL', -9), t('SOL', -11), t('BTC', 5), t('BTC', 6, 'short'), t('ETH', 4, 'short')];
  const s = tradeStats(trips, now);
  assert.equal(s.n, 7);
  assert.equal(s.wins, 3);
  assert.equal(s.maxLosingStreak, 4);
  assert.equal(s.byCoin[0].coin, 'BTC');
  assert.equal(s.avgHoldMs, 3599000);
  const codes = lessons(s).map((x) => x.code);
  assert.ok(codes.includes('worst-coin'));
  assert.ok(codes.includes('big-losses'));
  assert.ok(codes.includes('fees'));
  assert.ok(codes.includes('streak'));
});

test('a swing stop past liquidation is pulled inside it', () => {
  const p = { ...long, liquidationPx: 96 };
  const a = advise({ position: p, markPx: 100, orders: [], analysis: quiet, candles: bars([97, 94, 98], [101, 100, 102]) });
  const it = a.items.find((x) => x.code === 'no-stop');
  assert.equal(it.technical, 94 - 0.25);
  assert.equal(it.capped, true);
  assert.equal(it.px, 96 + 0.25);
  assert.ok(a.liqPct > 0 && a.liqAtr > 0);
});

test('a mark at or past liquidation is danger with no stop to suggest', () => {
  const p = { ...long, liquidationPx: 96 };
  const a = advise({ position: p, markPx: 95.5, orders: [], analysis: quiet, candles: bars([97, 94, 98], [101, 100, 102]) });
  assert.equal(a.items[0].code, 'liq-passed');
  assert.equal(a.liqPassed, true);
  assert.ok(a.liqPct < 0);
  assert.equal(a.suggestedStop, null);
  assert.ok(!a.items.some((x) => x.code === 'liq-near'));
});

test('no room between the mark and liquidation leaves no stop to suggest', () => {
  const short = { ...long, side: 'short', liquidationPx: 100.1 };
  const a = advise({ position: short, markPx: 100, orders: [], analysis: quiet, candles: bars([97, 99, 98], [101, 103, 102]) });
  const it = a.items.find((x) => x.code === 'no-stop');
  assert.equal(it.px, null);
  assert.equal(it.technical, 103 + 0.25);
  assert.ok(a.items.some((x) => x.code === 'liq-near'));
});

test('without a stop, a position up 1R is told to stop at entry, not to move a stop', () => {
  const a = advise({ position: long, markPx: 102, orders: [], analysis: quiet, candles: bars([99, 97, 100], [101, 102, 102]) });
  const it = a.items.find((x) => x.code === 'no-stop');
  assert.equal(it.px, 100);
  assert.equal(it.floor, 'breakeven');
  assert.equal(a.suggestedStop, 100);
  assert.ok(!a.items.some((x) => x.code === 'move-be'));
});

test('without a stop, a position up 2R is told to keep 1R and take half', () => {
  const a = advise({ position: long, markPx: 103.5, orders: [], analysis: quiet, candles: bars([99, 97, 100], [101, 103, 104]) });
  const it = a.items.find((x) => x.code === 'no-stop');
  // ATR is 1% of the mark, so 1R = 1.5 x 1.035.
  assert.ok(Math.abs(it.px - (100 + 1.5 * 1.035)) < 1e-9);
  assert.equal(it.floor, 'lock-1r');
  const tp = a.items.find((x) => x.code === 'take-partial');
  assert.equal(tp.hasStop, false);
});

test('a swing stop already above the 1R floor is kept', () => {
  const a = advise({ position: long, markPx: 104, orders: [], analysis: quiet, candles: bars([103, 103.5, 103.2], [104, 104, 104]) });
  const it = a.items.find((x) => x.code === 'no-stop');
  assert.ok(Math.abs(it.px - (103 - 0.25 * 1.04)) < 1e-9);
  assert.equal(it.floor, null);
});

test('the realised result of a period and the daily loss limit', () => {
  const trips = [{ closeTime: 100, net: -20 }, { closeTime: 200, net: -15 }, { closeTime: 300, net: 5 }, { closeTime: 50, net: 999 }];
  const r = periodResult(trips, 100);
  assert.deepEqual(r, { n: 3, net: -30, wins: 1 });
  assert.equal(lossLimitHit(r, 1000, 3), true);
  assert.equal(lossLimitHit(r, 1000, 5), false);
  assert.equal(lossLimitHit(r, 0, 3), false, 'no account value, no verdict');
  assert.equal(lossLimitHit(r, 1000, 0), false, 'a limit of 0 is off');
});
