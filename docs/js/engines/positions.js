// Read-only guidance for open Phantom Perps (Hyperliquid) positions, and the
// user's real results rebuilt from fills. Pure functions, no I/O. The view
// turns the codes below into Arabic text.

const EPS = 1e-9;
export const LEVELS = ['hold', 'watch', 'protect', 'exit', 'danger'];

const priceOf = (o) => (o.isTrigger && Number.isFinite(o.triggerPx) ? o.triggerPx : o.limitPx);

// Orders that close a position: reduce-only, position TP/SL or trigger orders on
// the closing side. The stop listed first is the one that triggers first.
export function protection(position, orders, markPx) {
  const dir = position.side === 'long' ? 1 : -1;
  const closing = position.side === 'long' ? 'sell' : 'buy';
  const ref = Number.isFinite(markPx) ? markPx : position.entryPx;
  const mine = (orders || []).filter((o) => o.coin === position.coin && o.side === closing && (o.reduceOnly || o.isPositionTpsl || o.isTrigger));
  const isStop = (o) => o.isTrigger && !/take profit/i.test(o.orderType || '') && (/stop/i.test(o.orderType || '') || (priceOf(o) - ref) * dir < 0);
  const size = Math.abs(position.size);
  const sizeOf = (o) => (o.isPositionTpsl && !(o.sz > 0) ? size : o.sz || 0);
  const stops = mine.filter(isStop).sort((a, b) => (priceOf(b) - priceOf(a)) * dir);
  const tps = mine.filter((o) => !isStop(o)).sort((a, b) => (priceOf(a) - priceOf(b)) * dir);
  const covered = stops.reduce((s, o) => s + sizeOf(o), 0);
  return {
    stop: stops[0] || null,
    stopPx: stops[0] ? priceOf(stops[0]) : null,
    stopCoverage: size > 0 ? Math.min(1, covered / size) : 0,
    takeProfits: tps.map((o) => ({ px: priceOf(o), sz: sizeOf(o) })),
  };
}

// A stop beyond the recent swing: the lowest low (long) or highest high (short)
// of the last `lookback` closed bars, with a quarter ATR of room.
export function swingStop(candles, side, atr, lookback = 30) {
  const n = candles?.length || 0;
  if (!n) return null;
  let lvl = side === 'long' ? Infinity : -Infinity;
  for (let i = Math.max(0, n - lookback); i < n; i++) {
    lvl = side === 'long' ? Math.min(lvl, candles[i].l) : Math.max(lvl, candles[i].h);
  }
  const pad = Number.isFinite(atr) ? atr * 0.25 : 0;
  return side === 'long' ? lvl - pad : lvl + pad;
}

// Rules, most severe first:
// danger  no stop, a stop that covers part of the size, a stop beyond liquidation,
//         or liquidation less than 2 ATR away
// exit    a medium/strong signal the other way while the highest timeframe trends against
// protect 1R reached without a stop at entry (move it), 2R reached (take half, stop to +1R)
// watch   a signal the other way, the highest timeframe against, or heavy funding paid
// hold    none of the above
export function advise({ position: p, markPx, orders = [], analysis = null, candles = null, funding = null }) {
  const dir = p.side === 'long' ? 1 : -1;
  const mark = Number.isFinite(markPx) ? markPx : p.entryPx;
  const prot = protection(p, orders, mark);
  const atrPx = analysis && Number.isFinite(analysis.atrPct) ? (analysis.atrPct / 100) * mark : null;
  const items = [];
  const add = (level, code, extra = {}) => items.push({ level, code, ...extra });

  const liq = p.liquidationPx > 0 ? p.liquidationPx : null;
  // Distance from the mark to liquidation: positive while the position is still open.
  const liqGap = liq ? (mark - liq) * dir : null;
  const liqPassed = liqGap !== null && liqGap <= 0;
  const liqPct = liq ? (liqGap / mark) * 100 : null;
  const liqAtr = liq && atrPx > 0 ? liqGap / atrPx : null;
  // A stop past the liquidation price never fills, because the position is closed
  // first. The swing stop is pulled inside liquidation, or dropped when there is no room.
  const technicalStop = !liqPassed && candles?.length ? swingStop(candles, p.side, atrPx) : null;
  let suggestedStop = technicalStop;
  if (liq && Number.isFinite(technicalStop)) {
    const inside = liq + dir * Math.max(atrPx > 0 ? 0.25 * atrPx : 0, 0.002 * mark);
    if ((technicalStop - inside) * dir < 0) suggestedStop = (mark - inside) * dir > 0 ? inside : null;
  }
  const stopCapped = Number.isFinite(technicalStop) && suggestedStop !== technicalStop;
  const stopPx = prot.stopPx;
  const hasStop = Number.isFinite(stopPx);
  const stopLossSide = hasStop && (p.entryPx - stopPx) * dir > 0;
  const riskPx = stopLossSide ? (p.entryPx - stopPx) * dir : atrPx > 0 ? 1.5 * atrPx : null;
  const R = riskPx > 0 ? ((mark - p.entryPx) * dir) / riskPx : null;

  // With no stop at all, a position already 1R (2R) up should not be allowed to turn
  // back into a loss: the suggestion is at least the entry (entry + 1R).
  let floor = null;
  if (!hasStop && !liqPassed && R !== null && R >= 1) {
    const px = R >= 2 ? p.entryPx + dir * riskPx : p.entryPx;
    if (!Number.isFinite(suggestedStop) || (suggestedStop - px) * dir < 0) {
      suggestedStop = px;
      floor = R >= 2 ? 'lock-1r' : 'breakeven';
    }
  }

  if (liqPassed) add('danger', 'liq-passed');
  if (!hasStop) add('danger', 'no-stop', { px: suggestedStop, capped: stopCapped && !floor, technical: technicalStop, floor });
  else if (prot.stopCoverage < 0.99) add('danger', 'stop-partial', { coverage: prot.stopCoverage });
  if (hasStop && liq && (stopPx - liq) * dir < 0) add('danger', 'stop-beyond-liq');
  if (liqAtr !== null && !liqPassed && liqAtr < 2) add('danger', 'liq-near', { atr: liqAtr, pct: liqPct });

  const sig = analysis?.signal;
  const opposite = sig && sig.side !== p.side && (sig.status === 'valid' || sig.status === 'missed') && analysis.quality && analysis.quality !== 'weak';
  const highAgainst = analysis?.trend && analysis.trend.high === -dir;
  if (opposite && highAgainst) add('exit', 'exit-signal', { strategy: sig.strategy, quality: analysis.quality, tf: analysis.trend.highTf });

  const lockedR = hasStop && !stopLossSide && riskPx > 0 ? ((stopPx - p.entryPx) * dir) / riskPx : null;
  if (R !== null && R >= 2 && !(lockedR !== null && lockedR >= 1)) add('protect', 'take-partial', { r: R, px: p.entryPx + dir * riskPx, hasStop });
  else if (hasStop && R !== null && R >= 1 && lockedR === null) add('protect', 'move-be', { px: p.entryPx });

  if (opposite && !highAgainst) add('watch', 'opposite-signal', { side: sig.side, strategy: sig.strategy });
  if (!opposite && highAgainst) add('watch', 'against-trend', { tf: analysis.trend.highTf });
  if (Number.isFinite(funding) && Number.isFinite(p.positionValue)) {
    const usd8h = p.positionValue * funding * 8 * dir;
    const apr = Math.abs(funding) * 24 * 365 * 100;
    if (usd8h > 0 && apr >= 50) add('watch', 'funding', { usd8h, apr });
  }

  const level = items.reduce((lv, it) => (LEVELS.indexOf(it.level) > LEVELS.indexOf(lv) ? it.level : lv), 'hold');
  items.sort((a, b) => LEVELS.indexOf(b.level) - LEVELS.indexOf(a.level));
  return {
    coin: p.coin,
    side: p.side,
    mark,
    entry: p.entryPx,
    liq,
    liqPct,
    liqAtr,
    liqPassed,
    stopPx,
    stopCoverage: prot.stopCoverage,
    suggestedStop,
    technicalStop,
    stopCapped,
    takeProfits: prot.takeProfits,
    riskPx,
    riskFromStop: stopLossSide,
    R,
    lockedR,
    level,
    items,
  };
}

const newTrip = (coin, side, time, partial) => ({
  coin, side, openTime: time, partial, pnl: 0, fees: 0, entryQty: 0, entryNotional: 0, exitQty: 0, exitNotional: 0, maxSize: 0, fills: 0,
});

const finish = (t, time) => ({
  ...t,
  closeTime: time,
  entryPx: t.entryQty ? t.entryNotional / t.entryQty : null,
  exitPx: t.exitQty ? t.exitNotional / t.exitQty : null,
  net: t.pnl - t.fees,
});

// Round trips (flat → position → flat) rebuilt from fills. A fill that flips
// the position closes one trip and opens the next. When the history starts in
// the middle of a position, that trip is marked `partial`.
export function roundTrips(fills) {
  const open = new Map();
  const closed = [];
  const sorted = [...(fills || [])].sort((a, b) => a.time - b.time || (a.tid || 0) - (b.tid || 0));
  for (const x of sorted) {
    if (!(x.sz > 0)) continue;
    const sgn = x.side === 'buy' ? 1 : -1;
    const start = Number.isFinite(x.startPosition) ? x.startPosition : 0;
    const fee = (Number.isFinite(x.fee) ? x.fee : 0) + (Number.isFinite(x.builderFee) ? x.builderFee : 0);
    const closing = Math.abs(start) > EPS && Math.sign(start) !== sgn ? Math.min(x.sz, Math.abs(start)) : 0;
    const opening = x.sz - closing;
    let cur = open.get(x.coin) || null;
    if (closing > 0) {
      if (!cur) cur = newTrip(x.coin, start > 0 ? 'long' : 'short', x.time, true);
      cur.pnl += Number.isFinite(x.closedPnl) ? x.closedPnl : 0;
      cur.fees += fee * (closing / x.sz);
      cur.exitQty += closing;
      cur.exitNotional += closing * x.px;
      cur.fills += 1;
      if (Math.abs(start) - closing <= EPS * Math.max(1, Math.abs(start))) {
        closed.push(finish(cur, x.time));
        cur = null;
      }
    }
    if (opening > EPS * Math.max(1, x.sz)) {
      const adding = Math.abs(start) > EPS && Math.sign(start) === sgn;
      if (!cur) cur = newTrip(x.coin, sgn > 0 ? 'long' : 'short', x.time, adding);
      cur.entryQty += opening;
      cur.entryNotional += opening * x.px;
      cur.fees += fee * (opening / x.sz);
      cur.fills += closing > 0 ? 0 : 1;
      cur.maxSize = Math.max(cur.maxSize, Math.abs(start + sgn * x.sz));
    }
    if (cur) open.set(x.coin, cur);
    else open.delete(x.coin);
  }
  return { closed, open: [...open.values()] };
}

const sumOf = (a, k) => a.reduce((s, t) => s + (Number.isFinite(t[k]) ? t[k] : 0), 0);

export function tradeStats(trips, now = Date.now()) {
  const n = trips.length;
  const wins = trips.filter((t) => t.net > 0);
  const losses = trips.filter((t) => t.net <= 0);
  const grossWin = sumOf(wins, 'net');
  const grossLoss = -sumOf(losses, 'net');
  let streak = 0;
  let maxLosingStreak = 0;
  for (const t of [...trips].sort((a, b) => a.closeTime - b.closeTime)) {
    streak = t.net <= 0 ? streak + 1 : 0;
    maxLosingStreak = Math.max(maxLosingStreak, streak);
  }
  const coins = new Map();
  for (const t of trips) {
    const c = coins.get(t.coin) || { coin: t.coin, n: 0, wins: 0, net: 0 };
    c.n += 1;
    c.wins += t.net > 0 ? 1 : 0;
    c.net += t.net;
    coins.set(t.coin, c);
  }
  const side = (s) => { const a = trips.filter((t) => t.side === s); return { n: a.length, net: sumOf(a, 'net') }; };
  const since = (days) => sumOf(trips.filter((t) => t.closeTime >= now - days * 86400000), 'net');
  const holds = trips.filter((t) => Number.isFinite(t.openTime) && Number.isFinite(t.closeTime) && !t.partial);
  return {
    n,
    wins: wins.length,
    winRate: n ? (wins.length / n) * 100 : 0,
    gross: sumOf(trips, 'pnl'),
    fees: sumOf(trips, 'fees'),
    net: sumOf(trips, 'net'),
    avgWin: wins.length ? grossWin / wins.length : 0,
    avgLoss: losses.length ? grossLoss / losses.length : 0,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : 0,
    best: n ? Math.max(...trips.map((t) => t.net)) : 0,
    worst: n ? Math.min(...trips.map((t) => t.net)) : 0,
    avgHoldMs: holds.length ? holds.reduce((s, t) => s + (t.closeTime - t.openTime), 0) / holds.length : null,
    maxLosingStreak,
    net7d: since(7),
    net30d: since(30),
    longs: side('long'),
    shorts: side('short'),
    byCoin: [...coins.values()].sort((a, b) => b.net - a.net),
  };
}

// What the user's own numbers say, as codes the view puts into words.
export function lessons(s) {
  const out = [];
  if (!s || s.n < 5) return out;
  const grossWin = s.avgWin * s.wins;
  if (s.fees > 0 && grossWin > 0 && s.fees / grossWin > 0.25) out.push({ code: 'fees', share: s.fees / grossWin });
  if (s.avgWin > 0 && s.avgLoss > s.avgWin * 1.5 && s.winRate < 65) out.push({ code: 'big-losses', ratio: s.avgLoss / s.avgWin });
  const worst = s.byCoin.filter((c) => c.n >= 3).sort((a, b) => a.net - b.net)[0];
  if (worst && worst.net < 0) out.push({ code: 'worst-coin', coin: worst.coin, net: worst.net });
  if (s.maxLosingStreak >= 4) out.push({ code: 'streak', k: s.maxLosingStreak });
  if (s.longs.n >= 5 && s.shorts.n >= 5 && Math.sign(s.longs.net) !== Math.sign(s.shorts.net)) {
    out.push({ code: 'side', better: s.longs.net > s.shorts.net ? 'long' : 'short' });
  }
  return out;
}

// Realised result of the round trips closed since `since`.
export function periodResult(trips, since) {
  const t = (trips || []).filter((x) => x.closeTime >= since);
  return { n: t.length, net: t.reduce((s, x) => s + x.net, 0), wins: t.filter((x) => x.net > 0).length };
}

// True once a period lost at least `limitPct` of the account. A limit of 0 is off.
export function lossLimitHit(result, accountValue, limitPct) {
  return accountValue > 0 && limitPct > 0 && result.net <= -(limitPct / 100) * accountValue;
}
