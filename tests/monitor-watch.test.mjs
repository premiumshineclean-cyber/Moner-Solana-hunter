import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  trackDelivered, collectOutcomes, settleOutcomes, outcomeMessage, ledgerStats,
  digestDue, digestKey, digestMessage, positionAlerts, lossLimitAlert, TRACK_KEEP,
} from '../monitor/watch.mjs';
import { markSeen } from '../monitor/scan.mjs';

const NOW = Date.parse('2026-12-20T10:00:00Z');
const H = 3_600_000;
const result = (o = {}) => ({
  coin: 'BTC', tf: '1h', quality: 'strong', price: 100, change24h: -1.2,
  trend: { base: -1, mid: 0, high: -1, midTf: '4h', highTf: '1d' },
  signal: { strategy: 'trend_pullback', side: 'long', time: 1700000000000, status: 'valid' },
  plan: { side: 'long', entry: 100, limitEntry: null, stop: 98, targets: [102, 104, 106], target: 104, leverage: 10, size: { qty: 1 } },
  evals: { trend_pullback: { all: { n: 20, winRate: 55, expectancyR: 0.4 } } },
  ...o,
});

test('delivered signals are followed once each, and only the newest are kept', () => {
  const state = { seen: {} };
  assert.equal(trackDelivered(state, [result(), result()], NOW), 1);
  assert.equal(state.tracked.length, 1);
  assert.equal(state.tracked[0].status, 'open');
  const many = Array.from({ length: TRACK_KEEP + 5 }, (_, k) => result({ signal: { strategy: 's', side: 'long', time: k, status: 'valid' } }));
  trackDelivered(state, many, NOW);
  assert.equal(state.tracked.length, TRACK_KEEP);
  assert.ok(!state.tracked.some((t) => t.id === 'BTC|s|0'), 'the oldest active trades are dropped first');
});

test('a finished trade is reported once, then moves to the track record', () => {
  const state = { seen: {} };
  trackDelivered(state, [result()], NOW);
  assert.equal(collectOutcomes(state).length, 0, 'an open trade has nothing to report');
  state.tracked[0] = { ...state.tracked[0], status: 'closed', reason: 'tp', R: 1.8, exitPx: 104, exitAt: NOW + 5 * H };
  const items = collectOutcomes(state);
  assert.equal(items.length, 1);
  assert.match(items[0].text, /الهدف/);
  assert.match(items[0].text, /\+1\.80R/);
  markSeen(state, items.map((i) => i.key), NOW);
  settleOutcomes(state, items.map((i) => i.key));
  assert.equal(state.tracked.length, 0);
  assert.equal(state.ledger.length, 1);
  assert.equal(collectOutcomes(state).length, 0);
});

test('outcome messages say what happened, including orders that never filled', () => {
  const base = { id: 'ETH|s|1', coin: 'ETH', side: 'short', strategy: 'trend_pullback', entry: 3010, limit: true, filledAt: NOW, createdAt: NOW };
  assert.match(outcomeMessage({ ...base, status: 'closed', reason: 'sl', R: -1.1, exitPx: 3060, exitAt: NOW + 2 * H }, ''), /الوقف/);
  assert.match(outcomeMessage({ ...base, status: 'closed', reason: 'be', R: 0.4, exitPx: 3000, exitAt: NOW + 2 * H }, ''), /سعر الدخول/);
  assert.match(outcomeMessage({ ...base, status: 'expired', exitAt: NOW + H }, 'https://x.github.io/a/'), /ما تنفّذ[\s\S]*https:\/\/x\.github\.io\/a\/#\/paper/);
  assert.match(outcomeMessage({ ...base, status: 'missed', exitAt: NOW + H }, ''), /قبل ما يتنفّذ/);
});

test('the track record counts closed trades in the window and orders that did not fill', () => {
  const ledger = [
    { status: 'closed', R: 2, exitAt: NOW - H }, { status: 'closed', R: -1, exitAt: NOW - 2 * H },
    { status: 'closed', R: 5, exitAt: NOW - 9 * 24 * H }, { status: 'expired', exitAt: NOW - H },
  ];
  const s = ledgerStats(ledger, NOW - 7 * 24 * H);
  assert.deepEqual(s, { n: 2, wins: 1, winRate: 50, sumR: 1, notFilled: 1 });
});

test('the digest goes out once a day, after its hour', () => {
  const state = { seen: {} };
  assert.equal(digestDue(state, Date.parse('2026-12-20T05:59:00Z'), 6), false);
  assert.equal(digestDue(state, Date.parse('2026-12-20T06:01:00Z'), 6), true);
  markSeen(state, [digestKey(Date.parse('2026-12-20T06:01:00Z'))], NOW);
  assert.equal(digestDue(state, Date.parse('2026-12-20T23:00:00Z'), 6), false);
  assert.equal(digestDue(state, Date.parse('2026-12-21T06:30:00Z'), 6), true);
});

test('the digest sums up BTC, the live signals and the track record', () => {
  const perps = { results: [result(), result({ coin: 'SOL', quality: 'medium', signal: { strategy: 'trend_pullback', side: 'short', time: 1, status: 'valid' }, plan: { side: 'short' } }), result({ coin: 'ETH', signal: null })] };
  const state = { seen: {}, tracked: [{ status: 'open' }], ledger: [{ status: 'closed', R: 2, exitAt: NOW - H }, { status: 'closed', R: -1, exitAt: NOW - H }] };
  const text = digestMessage({ perps, state, now: NOW, url: 'https://x.github.io/a/' });
  assert.match(text, /BTC/);
  assert.match(text, /هابط/);
  assert.match(text, /إشارات صالحة الآن: 2/);
  assert.match(text, /50%/);
  assert.match(text, /\+1\.00R/);
  assert.match(text, /مفتوحة الآن: 1/);
  assert.match(text, /ليست نصيحة مالية/);
});

const pos = (o = {}) => ({ coin: 'BTC', side: 'long', size: 0.1, entryPx: 100, liquidationPx: 90, leverage: 10, positionValue: 1000, unrealizedPnl: 0, ...o });
const stopOrder = { coin: 'BTC', side: 'sell', isTrigger: true, triggerPx: 95, orderType: 'Stop Market', reduceOnly: true, isPositionTpsl: false, sz: 0.1, limitPx: NaN };
const cfg = { liqAlertPct: 3, remindHours: 2 };

test('first run: known positions are not announced as new, but a missing stop is', () => {
  const r = positionAlerts({ account: { positions: [pos()] }, orders: [], mids: { BTC: 100 }, prev: undefined, seen: {}, now: NOW, config: cfg, url: '' });
  assert.deepEqual(r.items.map((i) => i.key.split('|')[0]), ['pos-nostop']);
  assert.deepEqual(Object.keys(r.snapshot), ['BTC|long']);
});

test('a new position is announced once, with its stop or the lack of one', () => {
  const prev = {};
  const a = positionAlerts({ account: { positions: [pos()] }, orders: [], mids: { BTC: 100 }, prev, seen: {}, now: NOW, config: cfg, url: '' });
  assert.equal(a.items.length, 1, 'the missing stop is part of the new-position message');
  assert.match(a.items[0].text, /مركز جديد/);
  assert.match(a.items[0].text, /بلا وقف/);
  assert.equal(a.items[0].extraKeys.length, 1);
  const seen = {};
  for (const it of a.items) for (const k of [it.key, ...(it.extraKeys || [])]) seen[k] = NOW;
  const b = positionAlerts({ account: { positions: [pos()] }, orders: [], mids: { BTC: 100 }, prev: a.snapshot, seen, now: NOW + H, config: cfg, url: '' });
  assert.equal(b.items.length, 0);
  const c = positionAlerts({ account: { positions: [pos()] }, orders: [stopOrder], mids: { BTC: 100 }, prev: {}, seen: {}, now: NOW, config: cfg, url: '' });
  assert.match(c.items[0].text, /الوقف 95/);
  assert.equal(c.items.length, 1);
});

test('a liquidation close to the price alerts again every few hours', () => {
  const p = pos({ liquidationPx: 98 });
  const prev = { 'BTC|long': { openedAt: NOW - 5 * H } };
  const a = positionAlerts({ account: { positions: [p] }, orders: [stopOrder], mids: { BTC: 100 }, prev, seen: {}, now: NOW, config: cfg, url: '' });
  assert.equal(a.items.length, 1);
  assert.match(a.items[0].text, /التصفية على بعد 2\.00%/);
  const seen = { [a.items[0].key]: NOW };
  assert.equal(positionAlerts({ account: { positions: [p] }, orders: [stopOrder], mids: { BTC: 100 }, prev, seen, now: NOW + H / 2, config: cfg, url: '' }).items.length, 0);
  assert.equal(positionAlerts({ account: { positions: [p] }, orders: [stopOrder], mids: { BTC: 100 }, prev, seen, now: NOW + 2 * H, config: cfg, url: '' }).items.length, 1);
});

test('a closed position is reported once and leaves the snapshot', () => {
  const prev = { 'BTC|long': { openedAt: NOW - 5 * H } };
  const r = positionAlerts({ account: { positions: [] }, orders: [], mids: {}, prev, seen: {}, now: NOW, config: cfg, url: 'https://x.github.io/a/' });
  assert.equal(r.items.length, 1);
  assert.match(r.items[0].text, /تسكّر/);
  assert.match(r.items[0].text, /#\/positions/);
  assert.deepEqual(r.snapshot, {});
});

test('an opposite signal with the daily trend against the position is an exit alert, once per signal', () => {
  const prev = { 'BTC|long': { openedAt: NOW - 5 * H } };
  const analysis = { atrPct: 1, quality: 'strong', trend: { base: -1, mid: -1, high: -1, highTf: '1d' }, signal: { side: 'short', strategy: 'trend_pullback', status: 'valid', time: 42 } };
  const args = { account: { positions: [pos()] }, orders: [stopOrder], mids: { BTC: 100 }, prev, now: NOW, config: cfg, url: '', analyses: { BTC: analysis } };
  const a = positionAlerts({ ...args, seen: {} });
  assert.equal(a.items.length, 1);
  assert.match(a.items[0].key, /^pos-exit\|BTC\|long\|.*\|42$/);
  assert.match(a.items[0].text, /اطلع أو صغّر/);
  assert.equal(positionAlerts({ ...args, seen: { [a.items[0].key]: NOW } }).items.length, 0);
});

test('a position 2R up with a stop is told to take half once', () => {
  const prev = { 'BTC|long': { openedAt: NOW - 5 * H } };
  const args = { account: { positions: [pos()] }, orders: [stopOrder], mids: { BTC: 111 }, prev, now: NOW, config: cfg, url: '', analyses: {} };
  const a = positionAlerts({ ...args, seen: {} });
  assert.deepEqual(a.items.map((i) => i.key.split('|')[0]), ['pos-tp']);
  assert.match(a.items[0].text, /سكّر نص المركز/);
});

test('a day that loses more than the limit gets one stop-trading alert', () => {
  const trips = [{ closeTime: NOW - H, net: -25 }, { closeTime: NOW - 2 * H, net: -10 }, { closeTime: NOW - 30 * H, net: -500 }];
  const args = { trips, accountValue: 1000, now: NOW, config: { dailyLossPct: 3 }, url: '' };
  const a = lossLimitAlert({ ...args, seen: {} });
  assert.equal(a.length, 1);
  assert.match(a[0].text, /وقّف تداول/);
  assert.equal(lossLimitAlert({ ...args, seen: { [a[0].key]: NOW } }).length, 0);
  assert.equal(lossLimitAlert({ ...args, config: { dailyLossPct: 5 }, seen: {} }).length, 0);
});
