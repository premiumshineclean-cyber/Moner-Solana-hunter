import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apr, fundingSummary, crowding, bookContext, hourlyProfile } from '../docs/js/engines/context.js';

test('funding summary averages the week and the last day', () => {
  const now = 10 * 86400000;
  const h = Array.from({ length: 168 }, (_, k) => ({ time: now - (168 - k) * 3600000, rate: k < 144 ? 0.00001 : 0.00005 }));
  const s = fundingSummary(h, now);
  assert.ok(Math.abs(s.avg24h - 0.00005) < 1e-15);
  assert.ok(Math.abs(s.avg7d - (144 * 0.00001 + 24 * 0.00005) / 168) < 1e-15);
  assert.equal(s.positiveShare, 1);
  assert.equal(fundingSummary([]), null);
});

test('crowding needs 30% a year, and checks the other venues and the week', () => {
  assert.equal(crowding({ hlHourly: 0.0000125 }).side, null);
  const hot = crowding({ hlHourly: 0.00005, venues: [{ venue: 'BinPerp', hourly: 0.0000125 }, { venue: 'HlPerp', hourly: 0.00005 }], avg7d: 0.00003 });
  assert.equal(hot.side, 'long');
  assert.equal(hot.level, 'high');
  assert.equal(hot.confirmed, true);
  assert.equal(hot.persistent, true);
  const local = crowding({ hlHourly: -0.00015, venues: [{ venue: 'BybitPerp', hourly: 0.000001 }] });
  assert.equal(local.side, 'short');
  assert.equal(local.level, 'extreme');
  assert.equal(local.hlOnly, true);
  assert.ok(Math.abs(apr(0.0000125) - 10.95) < 1e-9);
});

test('book context measures depth bands and finds walls', () => {
  const mid = 100;
  const bids = Array.from({ length: 20 }, (_, k) => ({ px: 100 - (k + 1) * 0.1, sz: k === 9 ? 50 : 1 }));
  const asks = Array.from({ length: 20 }, (_, k) => ({ px: 100 + (k + 1) * 0.1, sz: 1 }));
  const b = bookContext({ bids, asks }, mid);
  assert.equal(b.walls[0].side, 'bid');
  assert.ok(Math.abs(b.walls[0].distPct + 1) < 1e-9);
  assert.ok(b.bands[1].imbalance > 0.5);
  assert.ok(Math.abs(b.spreadPct - 0.2) < 1e-9);
  assert.equal(bookContext({ bids: [], asks }, mid), null);
});

test('hourly profile ranks hours by average range in the given time zone', () => {
  const H = 3600000;
  const candles = Array.from({ length: 24 * 30 }, (_, k) => {
    const hour = k % 24;
    const range = hour === 14 ? 3 : hour === 3 ? 0.2 : 1;
    return { t: k * H, o: 100, h: 100 + range, l: 100, c: 100, v: 10 };
  });
  const utc = hourlyProfile(candles);
  assert.equal(utc.busiest[0], 14);
  assert.equal(utc.quietest[0], 3);
  const local = hourlyProfile(candles, { tzOffsetMin: 120 });
  assert.equal(local.busiest[0], 16);
  assert.equal(hourlyProfile(candles.slice(0, 5)), null);
});

test("the hourly profile says how many days it really covers", () => {
  const H = 3600000;
  const bars = Array.from({ length: 24 * 10 }, (_, k) => ({ t: k * H, o: 100, h: 101 + (k % 24 === 14 ? 2 : 0), l: 99, c: 100, v: 1 }));
  const p = hourlyProfile(bars);
  assert.equal(p.days, 10);
  assert.equal(p.busiest[0], 14);
});

test('a trade either joins the crowded side or takes the other one', async () => {
  const { crowdFit } = await import('../docs/js/engines/context.js');
  assert.equal(crowdFit('long', { side: 'long' }), 'with');
  assert.equal(crowdFit('short', { side: 'long' }), 'against');
  assert.equal(crowdFit('long', { side: null }), null);
  assert.equal(crowdFit('long', null), null);
});

test('an altcoin trade against the daily BTC trend is flagged', async () => {
  const { btcAgainst } = await import('../docs/js/engines/context.js');
  assert.equal(btcAgainst('long', { high: -1, highTf: '1d' }), true);
  assert.equal(btcAgainst('short', { high: -1, highTf: '1d' }), false);
  assert.equal(btcAgainst('long', { high: 0, highTf: '1d' }), false);
  assert.equal(btcAgainst('long', null), false);
});
