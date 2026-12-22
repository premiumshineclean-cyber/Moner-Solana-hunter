// Paper trades on spot memes and launches, run by the server every few seconds
// so the hunter learns which of its own picks actually paid. No money moves: a
// trade is opened at the price seen, sells half at 2x (the most repeated rule:
// take your stake out), then the stop moves to the entry and trails 40% under
// the best price; a launch that goes nowhere is closed after 24 h, a meme
// after 72 h. Costs (swap fee, slippage, priority fee) are charged as a flat
// share of the result because on small coins they are large. Each trade also
// keeps the furthest it went for and against us and where it stood after 1, 4
// and 24 hours, whether or not it was still open then.

export const SPOT = {
  costPct: 3,
  firstTakeX: 2,
  firstTakeFrac: 0.5,
  trailPct: 40,
  stopPct: { launch: 35, meme: 30 },
  maxHours: { launch: 24, meme: 72 },
  keep: 300,
};
export const HORIZONS = [['h1', 3600_000], ['h4', 4 * 3600_000], ['h24', 24 * 3600_000]];

const clampStop = (pct, kind) => {
  const v = Number(pct);
  return v > 0 && v < 95 ? v : SPOT.stopPct[kind] || 30;
};

// `tier` separates what the score called suitable ('enter') from trades taken
// only to learn ('test'): the two are never averaged together silently.
export function openSpot({ kind = 'meme', mint, symbol = '', name = '', price, at, stopPct, reason = '', score = null, tier = '', confidence = null, explosive = null, factors = null } = {}) {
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
    ...(tier ? { tier } : {}),
    ...(confidence !== null ? { confidence } : {}),
    ...(explosive !== null ? { explosive } : {}),
    ...(factors ? { f: factors } : {}),
    trough: price,
    marks: {},
  };
}

// The furthest a trade went, in percent of its entry.
const pctOf = (t, px) => (px / t.entry - 1) * 100;
export const maxUp = (t) => (t.peak > 0 ? pctOf(t, t.peak) : NaN);
export const maxDown = (t) => (t.trough > 0 ? pctOf(t, t.trough) : NaN);

// Where the trade's own coin stood at each horizon. A closed trade keeps being
// marked until its last horizon, so an early exit can be judged too.
export function markSpot(t, price, at) {
  if (!t || !(price > 0)) return t;
  let marks = null;
  for (const [k, ms] of HORIZONS) if ((t.marks || {})[k] === undefined && at - t.at >= ms) (marks ||= { ...(t.marks || {}) })[k] = Math.round(pctOf(t, price) * 100) / 100;
  return marks ? { ...t, marks } : t;
}
export const needsMark = (t, now) => HORIZONS.some(([k, ms]) => (t.marks || {})[k] === undefined && now - t.at < ms + 30 * 60_000) && Boolean(t.marks);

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
// itself: a coin that fell through it between two checks sold where it was. A
// reading that arrives after a newer one is left out.
export function stepSpot(t, price, at) {
  if (!t || t.status !== 'open' || at < t.lastAt) return t;
  const maxMs = (SPOT.maxHours[t.kind] || 72) * 3600_000;
  if (!(price > 0)) {
    if (at - t.at >= maxMs) return { ...closeSpot(t, t.last, at, 'time'), stale: true };
    return t;
  }
  const n = { ...markSpot(t, price, at), last: price, lastAt: at, peak: Math.max(t.peak, price), trough: Math.min(t.trough ?? t.entry, price) };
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
    avgUpPct: avg(closed.map(maxUp)),
    avgDownPct: avg(closed.map(maxDown)),
  };
}

const avg = (xs) => {
  const v = xs.filter(Number.isFinite);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN;
};

// How the coins bought stood after each horizon: share above the entry once
// the costs are paid, and the middle one.
export function horizonStats(list = []) {
  return Object.fromEntries(HORIZONS.map(([k]) => {
    const v = list.map((t) => t.marks?.[k]).filter(Number.isFinite);
    return [k, { n: v.length, winRate: v.length ? (v.filter((x) => x > SPOT.costPct).length / v.length) * 100 : NaN, medianPct: median(v), avgPct: avg(v) }];
  }));
}

export function spotStats(list = []) {
  return {
    ...statsOf(list),
    byKind: { launch: statsOf(list.filter((t) => t.kind === 'launch')), meme: statsOf(list.filter((t) => t.kind === 'meme')) },
    byTier: { enter: statsOf(list.filter((t) => t.tier === 'enter')), test: statsOf(list.filter((t) => t.tier !== 'enter')) },
    horizons: horizonStats(list),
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
