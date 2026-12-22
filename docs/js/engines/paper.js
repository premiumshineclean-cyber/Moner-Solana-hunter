// Paper trading: a signal walked forward on real 5-minute candles with the
// rules the app gives the user. Limit entries wait 6 signal bars, the stop
// counts first inside a bar (as in the backtest), the stop moves to entry once
// target 1 trades, and the trade ends at the main target or after 48 signal
// bars. Each trade keeps how far it went for it and against it, in R, and where
// it stood after 1, 4 and 24 hours. Pure functions; paperbook.js stores and
// feeds them.
import { intervalMs } from '../ta/mtf.js';
import { stats } from '../ta/backtest.js';

export const PAPER = { evalTf: '5m', pendingBars: 6, maxBars: 48, keep: 300 };
export const ACTIVE = new Set(['open', 'pending']);
export const PAPER_HORIZONS = [['h1', 3600_000], ['h4', 4 * 3600_000], ['h24', 24 * 3600_000]];

const ceilTo = (t, ms) => Math.ceil(t / ms) * ms;

export function paperFromPlan(res, { now = Date.now(), auto = false, feePct = 0.095, score = null, factors = null } = {}) {
  const s = res?.signal;
  const p = res?.plan;
  if (!s || !p || !Array.isArray(p.targets) || !p.targets.length) return null;
  const tfMs = intervalMs(res.tf);
  const limit = Number.isFinite(p.limitEntry);
  const bt = res.evals?.[s.strategy]?.all;
  return {
    id: `${res.coin}|${s.strategy}|${s.time}`,
    coin: res.coin,
    side: p.side,
    strategy: s.strategy,
    quality: res.quality || null,
    tf: res.tf,
    auto,
    createdAt: now,
    entry: limit ? p.limitEntry : p.entry,
    limit,
    stop: p.stop,
    curStop: p.stop,
    targets: p.targets.slice(),
    target: Number.isFinite(p.target) ? p.target : p.targets[p.targets.length > 1 ? 1 : 0],
    leverage: p.leverage,
    qty: Number.isFinite(p.size?.qty) ? p.size.qty : null,
    feePct,
    bt: bt ? { n: bt.n, winRate: bt.winRate, expectancyR: bt.expectancyR } : null,
    status: limit ? 'pending' : 'open',
    filledAt: limit ? null : now,
    pendingUntil: limit ? now + PAPER.pendingBars * tfMs : null,
    expiresAt: limit ? null : now + PAPER.maxBars * tfMs,
    cursor: ceilTo(now, intervalMs(PAPER.evalTf)),
    t1Done: false,
    exitAt: null,
    exitPx: null,
    reason: null,
    R: null,
    pnlUsd: null,
    mfeR: 0,
    maeR: 0,
    marks: {},
    ...(score !== null ? { score } : {}),
    ...(factors ? { f: factors } : {}),
  };
}

const riskOf = (t) => Math.abs(t.entry - t.stop);
const moveR = (t, px) => ((px - t.entry) * (t.side === 'long' ? 1 : -1)) / riskOf(t);
const r2 = (x) => Math.round(x * 100) / 100;

export function closePaper(t, px, at, reason) {
  const dir = t.side === 'long' ? 1 : -1;
  const fee = t.feePct / 100;
  const risk = riskOf(t);
  const net = (px - t.entry) * dir - fee * (t.entry + px);
  const R = risk > 0 ? net / risk : 0;
  const out = {
    ...t,
    status: 'closed',
    exitAt: at,
    exitPx: px,
    reason,
    R,
    pnlUsd: Number.isFinite(t.qty) ? t.qty * net : null,
  };
  if (!t.marks || !(risk > 0)) return out;
  // The exit is part of the range. After it the trade is over: the horizons
  // still ahead keep its result.
  const m = moveR(t, px);
  out.mfeR = r2(Math.max(t.mfeR || 0, m));
  out.maeR = r2(Math.min(t.maeR || 0, m));
  out.marks = { ...t.marks };
  for (const [k] of PAPER_HORIZONS) if (out.marks[k] === undefined) out.marks[k] = r2(R);
  return out;
}

// One bar the trade lived through: its best and worst price, and where it
// closed if a horizon passed inside it.
function seen(t, b, step) {
  if (!t.marks || !(riskOf(t) > 0)) return t;
  const dir = t.side === 'long' ? 1 : -1;
  const n = { ...t, mfeR: r2(Math.max(t.mfeR || 0, moveR(t, dir === 1 ? b.h : b.l))), maeR: r2(Math.min(t.maeR || 0, moveR(t, dir === 1 ? b.l : b.h))) };
  if (b.closed) for (const [k, ms] of PAPER_HORIZONS) if (n.marks[k] === undefined && b.t + step - n.filledAt >= ms) n.marks = { ...n.marks, [k]: r2(moveR(n, b.c)) };
  return n;
}

// `bars` are closed 5-minute candles, oldest first; `live` is the one still
// forming. A closed bar before `cursor` was applied already and is skipped;
// the live bar is looked at but never marked as applied.
export function stepPaper(trade, bars, { live = null } = {}) {
  let t = { ...trade };
  if (!ACTIVE.has(t.status)) return t;
  const step = intervalMs(PAPER.evalTf);
  const dir = t.side === 'long' ? 1 : -1;
  const list = (bars || []).filter((b) => b.t >= t.cursor).map((b) => ({ ...b, closed: true }));
  if (live && live.t >= t.cursor) list.push({ ...live, closed: false });
  const crossed = (b, px) => (dir === 1 ? b.l <= px : b.h >= px);
  const reached = (b, px) => (dir === 1 ? b.h >= px : b.l <= px);
  for (const b of list) {
    if (t.status === 'pending') {
      if (b.t >= t.pendingUntil) return { ...t, status: 'expired', exitAt: t.pendingUntil };
      if (!crossed(b, t.entry)) {
        if (reached(b, t.target)) return { ...t, status: 'missed', exitAt: b.t };
        if (b.closed) t.cursor = b.t + step;
        continue;
      }
      t = { ...t, status: 'open', filledAt: b.t, expiresAt: b.t + PAPER.maxBars * intervalMs(t.tf) };
      // In the bar that fills the order only the stop may act: what came first is unknown.
      if (crossed(b, t.curStop)) return closePaper(t, t.curStop, b.t, 'sl');
      if (b.closed) t.cursor = b.t + step;
      continue;
    }
    if (crossed(b, t.curStop)) return closePaper(t, t.curStop, b.t, t.t1Done ? 'be' : 'sl');
    if (reached(b, t.target)) return closePaper(t, t.target, b.t, 'tp');
    t = seen(t, b, step);
    if (!t.t1Done && reached(b, t.targets[0])) t = { ...t, t1Done: true, curStop: t.entry };
    if (b.closed && b.t + step >= t.expiresAt) return closePaper(t, b.c, b.t + step, 'time');
    if (b.closed) t.cursor = b.t + step;
  }
  return t;
}

// Walks every active trade forward on its coin's 5-minute candles, fetching
// each coin once. `fetchCandles(coin, tf, bars)` resolves to { candles, live };
// a failed fetch leaves that coin's trades for the next round. Updates `list` in
// place and returns how many trades changed.
export async function advanceTrades(list, { now = Date.now(), fetchCandles }) {
  const step = intervalMs(PAPER.evalTf);
  const need = new Map();
  for (const t of list) {
    if (!ACTIVE.has(t.status)) continue;
    const bars = Math.min(5000, Math.ceil((now - t.cursor) / step) + 2);
    need.set(t.coin, Math.max(need.get(t.coin) || 3, bars));
  }
  let changed = 0;
  for (const [coin, bars] of need) {
    let data;
    try { data = await fetchCandles(coin, PAPER.evalTf, bars); } catch { continue; }
    for (let k = 0; k < list.length; k++) {
      const t = list[k];
      if (t.coin !== coin || !ACTIVE.has(t.status)) continue;
      const u = stepPaper(t, data?.candles, { live: data?.live });
      if (u.status !== t.status || u.cursor !== t.cursor || u.t1Done !== t.t1Done) {
        list[k] = u;
        changed += 1;
      }
    }
  }
  return changed;
}

// Share of trades ahead of their entry at each horizon, and how far they went.
export function paperHorizons(trades) {
  const list = (trades || []).filter((t) => t.marks);
  const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const closed = list.filter((t) => t.status === 'closed');
  return {
    marks: Object.fromEntries(PAPER_HORIZONS.map(([k]) => {
      const v = list.map((t) => t.marks[k]).filter(Number.isFinite);
      return [k, { n: v.length, winRate: v.length ? (v.filter((x) => x > 0).length / v.length) * 100 : null, avgR: mean(v) }];
    })),
    avgMfeR: mean(closed.map((t) => t.mfeR).filter(Number.isFinite)),
    avgMaeR: mean(closed.map((t) => t.maeR).filter(Number.isFinite)),
  };
}

function groupStats(closed, key) {
  const m = new Map();
  for (const t of closed) {
    const k = t[key];
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(t);
  }
  return [...m.entries()].map(([k, a]) => {
    const withBt = a.filter((t) => Number.isFinite(t.bt?.expectancyR));
    return {
      key: k,
      ...stats(a.map((t) => ({ R: t.R, bars: 0 }))),
      btExpectancyR: withBt.length ? withBt.reduce((s, t) => s + t.bt.expectancyR, 0) / withBt.length : null,
    };
  }).sort((a, b) => b.n - a.n);
}

export function paperStats(trades) {
  const list = trades || [];
  const closed = list.filter((t) => t.status === 'closed' && Number.isFinite(t.R)).sort((a, b) => a.exitAt - b.exitAt);
  const withBt = closed.filter((t) => Number.isFinite(t.bt?.expectancyR));
  return {
    all: stats(closed.map((t) => ({ R: t.R, bars: 0 }))),
    usd: closed.reduce((s, t) => s + (Number.isFinite(t.pnlUsd) ? t.pnlUsd : 0), 0),
    btExpectancyR: withBt.length ? withBt.reduce((s, t) => s + t.bt.expectancyR, 0) / withBt.length : null,
    open: list.filter((t) => t.status === 'open').length,
    pending: list.filter((t) => t.status === 'pending').length,
    notFilled: list.filter((t) => t.status === 'missed' || t.status === 'expired').length,
    byStrategy: groupStats(closed, 'strategy'),
    byCoin: groupStats(closed, 'coin'),
    curve: closed.map((t) => ({ exitTime: t.exitAt, R: t.R })),
  };
}

// The forward test against the backtest, in words the view can show.
export function paperVerdict(s, minTrades = 10) {
  if (!s || s.all.n < minTrades) return 'early';
  if (!(s.all.expectancyR > 0)) return 'losing';
  if (Number.isFinite(s.btExpectancyR) && s.btExpectancyR > 0 && s.all.expectancyR < s.btExpectancyR * 0.5) return 'weaker';
  return 'on-track';
}
