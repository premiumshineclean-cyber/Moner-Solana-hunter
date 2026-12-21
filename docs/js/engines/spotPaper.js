// Paper trades on spot memes and launches, run by the server every minute so
// the hunter learns which of its own picks actually paid. No money moves: a
// trade is opened at the price seen, sells half at 2x (the most repeated rule:
// take your stake out), then the stop moves to the entry and trails 40% under
// the best price; a launch that goes nowhere is closed after 24 h, a meme
// after 72 h. Costs (swap fee, slippage, priority fee) are charged as a flat
// share of the result because on small coins they are large.

export const SPOT = {
  costPct: 3,
  firstTakeX: 2,
  firstTakeFrac: 0.5,
  trailPct: 40,
  stopPct: { launch: 35, meme: 30 },
  maxHours: { launch: 24, meme: 72 },
  keep: 300,
};

const clampStop = (pct, kind) => {
  const v = Number(pct);
  return v > 0 && v < 95 ? v : SPOT.stopPct[kind] || 30;
};

export function openSpot({ kind = 'meme', mint, symbol = '', name = '', price, at, stopPct, reason = '', score = null } = {}) {
  if (!mint || !(price > 0) || !Number.isFinite(at)) return null;
  const k = kind === 'launch' ? 'launch' : 'meme';
  const sp = clampStop(stopPct, k);
  return {
    id: `${k}:${mint}:${at}`,
    kind: k,
    mint,
    symbol: String(symbol).slice(0, 20),
    name: String(name).slice(0, 60),
    entry: price,
    at,
    stopPct: sp,
    stop: price * (1 - sp / 100),
    peak: price,
    half: false,
    takePx: null,
    takeAt: null,
    last: price,
    lastAt: at,
    status: 'open',
    reason: String(reason).slice(0, 200),
    score,
  };
}

export function closeSpot(t, px, at, reason) {
  const exitPx = px > 0 ? px : 0;
  const gross = t.half
    ? SPOT.firstTakeFrac * (t.takePx / t.entry) + (1 - SPOT.firstTakeFrac) * (exitPx / t.entry)
    : exitPx / t.entry;
  const net = gross * (1 - SPOT.costPct / 100);
  return {
    ...t,
    status: 'closed',
    exitPx,
    exitAt: at,
    exitReason: reason,
    mult: net,
    pnlPct: (net - 1) * 100,
    r: (net - 1) / (t.stopPct / 100),
  };
}

// One price check. A stop is filled at the price seen, never at the stop
// itself: a coin that fell through it between two checks sold where it was.
export function stepSpot(t, price, at) {
  if (!t || t.status !== 'open') return t;
  const maxMs = (SPOT.maxHours[t.kind] || 72) * 3600_000;
  if (!(price > 0)) {
    if (at - t.at >= maxMs) return { ...closeSpot(t, t.last, at, 'time'), stale: true };
    return t;
  }
  const n = { ...t, last: price, lastAt: at, peak: Math.max(t.peak, price) };
  if (!n.half && price >= n.entry * SPOT.firstTakeX) {
    n.half = true;
    n.takePx = n.entry * SPOT.firstTakeX;
    n.takeAt = at;
    n.stop = Math.max(n.stop, n.entry);
  }
  n.stop = Math.max(n.stop, n.peak * (1 - SPOT.trailPct / 100));
  if (price <= n.stop) return closeSpot(n, price, at, n.half || n.stop >= n.entry ? 'trail' : 'stop');
  if (at - n.at >= maxMs) return closeSpot(n, price, at, 'time');
  return n;
}

function median(xs) {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function statsOf(list) {
  const closed = list.filter((t) => t.status === 'closed');
  const pnl = closed.map((t) => t.pnlPct);
  const wins = closed.filter((t) => t.pnlPct > 0).length;
  return {
    n: closed.length,
    open: list.length - closed.length,
    wins,
    winRate: closed.length ? (wins / closed.length) * 100 : NaN,
    avgPct: pnl.length ? pnl.reduce((a, b) => a + b, 0) / pnl.length : NaN,
    medianPct: median(pnl),
    bestPct: pnl.length ? Math.max(...pnl) : NaN,
    worstPct: pnl.length ? Math.min(...pnl) : NaN,
    hit2x: closed.filter((t) => t.half).length,
  };
}

export function spotStats(list = []) {
  return {
    ...statsOf(list),
    byKind: { launch: statsOf(list.filter((t) => t.kind === 'launch')), meme: statsOf(list.filter((t) => t.kind === 'meme')) },
  };
}

// Equal stake per trade: the running sum of results, oldest close first.
export function spotEquity(list = []) {
  let sum = 0;
  return list
    .filter((t) => t.status === 'closed')
    .sort((a, b) => a.exitAt - b.exitAt)
    .map((t) => { sum += t.pnlPct; return { t: t.exitAt, v: sum }; });
}
