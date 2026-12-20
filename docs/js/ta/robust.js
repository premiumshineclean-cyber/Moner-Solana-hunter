// How far to trust a backtest. Walk-forward folds: does the edge show up in
// every quarter of the history, or did one lucky stretch make it? Monte Carlo:
// the same trades in thousands of random orders, at the user's risk per trade,
// to see the drawdowns and losing runs chance alone can produce. Seeded, so the
// same trades always give the same numbers.
import { stats } from './backtest.js';

export function folds(trades, from, to, k = 4) {
  const span = Math.max(1, to - from);
  return Array.from({ length: k }, (_, j) => {
    const a = from + Math.floor((span * j) / k);
    const b = j === k - 1 ? Math.max(to, a + 1) : from + Math.floor((span * (j + 1)) / k);
    return { from: a, to: b, ...stats((trades || []).filter((t) => t.entryIndex >= a && t.entryIndex < b)) };
  });
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const percentile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))))];
const sortNum = (a) => a.slice().sort((x, y) => x - y);

// Bootstrap: each run draws n trades with replacement from the results in R.
// Equity compounds at `riskPct` of the balance per trade.
export function monteCarlo(rs, { runs = 2000, riskPct = 1, seed = 7, ruinPct = 50, n = rs?.length || 0 } = {}) {
  if (!rs?.length || !n) return null;
  const rnd = mulberry32(seed);
  const risk = riskPct / 100;
  const finalR = [];
  const ddR = [];
  const ddPct = [];
  const finalPct = [];
  let losing = 0;
  let ruined = 0;
  for (let r = 0; r < runs; r++) {
    let eq = 0;
    let peak = 0;
    let dd = 0;
    let bal = 1;
    let top = 1;
    let worst = 0;
    for (let i = 0; i < n; i++) {
      const x = rs[Math.floor(rnd() * rs.length)];
      eq += x;
      if (eq > peak) peak = eq;
      if (peak - eq > dd) dd = peak - eq;
      bal *= Math.max(0, 1 + risk * x);
      if (bal > top) top = bal;
      if (1 - bal / top > worst) worst = 1 - bal / top;
    }
    finalR.push(eq);
    ddR.push(dd);
    ddPct.push(worst * 100);
    finalPct.push((bal - 1) * 100);
    if (eq < 0) losing += 1;
    if (worst * 100 >= ruinPct) ruined += 1;
  }
  const F = sortNum(finalR);
  const D = sortNum(ddR);
  const DP = sortNum(ddPct);
  const FP = sortNum(finalPct);
  return {
    runs,
    n,
    riskPct,
    ruinPct,
    totalR: { p5: percentile(F, 0.05), p50: percentile(F, 0.5), p95: percentile(F, 0.95) },
    maxDdR: { p50: percentile(D, 0.5), p95: percentile(D, 0.95) },
    maxDdPct: { p50: percentile(DP, 0.5), p95: percentile(DP, 0.95) },
    finalPct: { p5: percentile(FP, 0.05), p50: percentile(FP, 0.5), p95: percentile(FP, 0.95) },
    probLoss: (losing / runs) * 100,
    probRuin: (ruined / runs) * 100,
  };
}

// steady: every fold with trades is positive; mostly: at least 3 of 4; patchy: less.
export function robustness(evaluation, { from, to, riskPct = 1, runs = 2000, seed = 7 } = {}) {
  const trades = evaluation?.trades || [];
  const fs = folds(trades, from, to, 4);
  const withTrades = fs.filter((x) => x.n > 0);
  const positive = withTrades.filter((x) => x.expectancyR > 0).length;
  const verdict = withTrades.length < 3 ? 'thin' : positive === withTrades.length ? 'steady' : positive >= 3 ? 'mostly' : 'patchy';
  return {
    folds: fs,
    positive,
    covered: withTrades.length,
    verdict,
    mc: trades.length >= 5 ? monteCarlo(trades.map((t) => t.R), { runs, riskPct, seed }) : null,
  };
}
