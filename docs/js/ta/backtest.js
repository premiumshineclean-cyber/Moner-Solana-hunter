// Event-driven backtester with the same rules the live signals follow:
// - the signal is judged on a closed bar, entry is the NEXT bar's open (+slippage)
// - skip the trade if that open is already past the stop or the target
// - one position at a time, exits: stop, target, or time limit
// - if stop and target are both inside one bar, assume the stop hit first
// - a gap through the stop fills at the open (worse than the stop)
// - fees are charged on both fills; results are in R (multiples of the risk)

export const DEFAULTS = { startIndex: 250, feePct: 0.095, slipPct: 0.02, maxBars: 48, recentFrac: 0.3 };

function closeTrade(ctx, pos, i, exit, reason, fee) {
  const { sig, dir, entry, risk, entryIndex } = pos;
  return {
    strategy: sig.strategy,
    side: sig.side,
    signalIndex: sig.signalIndex,
    entryIndex,
    exitIndex: i,
    entryTime: ctx.candles?.[entryIndex]?.t ?? null,
    exitTime: ctx.candles?.[i]?.t ?? null,
    entry,
    exit,
    stop: sig.stop,
    target: sig.target,
    reason,
    R: ((exit - entry) * dir - fee * (entry + exit)) / risk,
    bars: i - entryIndex + 1,
  };
}

export function backtest(ctx, signalFn, opts = {}) {
  const { startIndex, feePct, slipPct, maxBars } = { ...DEFAULTS, ...opts };
  const { n, o, h, l, c } = ctx;
  const fee = feePct / 100;
  const slip = slipPct / 100;
  const trades = [];
  let pending = null;
  let pos = null;
  for (let i = Math.max(0, startIndex); i < n; i++) {
    if (pending) {
      const sig = pending;
      pending = null;
      const dir = sig.side === 'long' ? 1 : -1;
      if ((o[i] - sig.stop) * dir > 0 && (sig.target - o[i]) * dir > 0) {
        const entry = o[i] * (1 + dir * slip);
        const risk = (entry - sig.stop) * dir;
        if (risk > 0) pos = { sig, dir, entry, risk, entryIndex: i };
      }
    }
    if (pos) {
      const { sig, dir } = pos;
      let exit = null;
      let reason = null;
      if (i > pos.entryIndex) {
        if ((o[i] - sig.stop) * dir <= 0) { exit = o[i] * (1 - dir * slip); reason = 'sl'; }
        else if ((o[i] - sig.target) * dir >= 0) { exit = o[i]; reason = 'tp'; }
      }
      if (exit === null) {
        const hitStop = dir === 1 ? l[i] <= sig.stop : h[i] >= sig.stop;
        const hitTarget = dir === 1 ? h[i] >= sig.target : l[i] <= sig.target;
        if (hitStop) { exit = sig.stop * (1 - dir * slip); reason = 'sl'; }
        else if (hitTarget) { exit = sig.target; reason = 'tp'; }
        else if (i - pos.entryIndex + 1 >= maxBars) { exit = c[i] * (1 - dir * slip); reason = 'time'; }
      }
      if (exit !== null) {
        trades.push(closeTrade(ctx, pos, i, exit, reason, fee));
        pos = null;
      }
    }
    if (!pos && !pending && i < n - 1) {
      const sig = signalFn(ctx, i);
      if (sig) pending = { ...sig, signalIndex: i };
    }
  }
  let open = null;
  if (pos) {
    const last = c[n - 1];
    open = {
      strategy: pos.sig.strategy,
      side: pos.sig.side,
      signalIndex: pos.sig.signalIndex,
      entryIndex: pos.entryIndex,
      entry: pos.entry,
      stop: pos.sig.stop,
      target: pos.sig.target,
      bars: n - pos.entryIndex,
      openR: ((last - pos.entry) * pos.dir) / pos.risk,
    };
  }
  return { trades, open };
}

export function stats(trades) {
  const n = trades.length;
  if (!n) {
    return { n: 0, wins: 0, winRate: 0, totalR: 0, expectancyR: 0, profitFactor: 0, maxDrawdownR: 0, avgWinR: 0, avgLossR: 0, avgBars: 0, sdR: 0, tStat: 0 };
  }
  let wins = 0;
  let grossWin = 0;
  let grossLoss = 0;
  let equity = 0;
  let peak = 0;
  let maxDd = 0;
  let bars = 0;
  for (const t of trades) {
    if (t.R > 0) { wins += 1; grossWin += t.R; } else grossLoss -= t.R;
    equity += t.R;
    if (equity > peak) peak = equity;
    if (peak - equity > maxDd) maxDd = peak - equity;
    bars += t.bars || 0;
  }
  const mean = equity / n;
  let ss = 0;
  for (const t of trades) ss += (t.R - mean) ** 2;
  const sdR = n > 1 ? Math.sqrt(ss / (n - 1)) : 0;
  // How many standard errors the average trade sits above zero: about 2 or
  // more is hard to get by luck, under 1 is noise.
  const tStat = n > 1 ? (sdR > 0 ? mean / (sdR / Math.sqrt(n)) : Math.sign(mean) * 99) : 0;
  return {
    n,
    wins,
    winRate: (wins / n) * 100,
    totalR: equity,
    expectancyR: mean,
    sdR,
    tStat,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : 0,
    maxDrawdownR: maxDd,
    avgWinR: wins ? grossWin / wins : 0,
    avgLossR: n - wins ? grossLoss / (n - wins) : 0,
    avgBars: bars / n,
  };
}

export const statsR = (rs) => stats((rs || []).map((R) => ({ R })));

// Walk-forward folds: the bars from `from` to `to` split into k equal stretches,
// with the stats of the trades that entered in each.
export function folds(trades, from, to, k = 4) {
  const span = Math.max(1, to - from);
  return Array.from({ length: k }, (_, j) => {
    const a = from + Math.floor((span * j) / k);
    const b = j === k - 1 ? Math.max(to, a + 1) : from + Math.floor((span * (j + 1)) / k);
    return { from: a, to: b, ...stats((trades || []).filter((t) => t.entryIndex >= a && t.entryIndex < b)) };
  });
}

// steady: every fold with trades made money; mostly: at least 3 did; patchy:
// fewer; thin: under 3 folds have trades at all.
export function consistency(trades, from, to, k = 4) {
  const fs = folds(trades, from, to, k);
  const withTrades = fs.filter((x) => x.n > 0);
  const positive = withTrades.filter((x) => x.expectancyR > 0).length;
  const verdict = withTrades.length < 3 ? 'thin' : positive === withTrades.length ? 'steady' : positive >= 3 ? 'mostly' : 'patchy';
  return { folds: fs, positive, covered: withTrades.length, verdict };
}

// How much evidence a grade needs. A market's own history decides first; a
// strategy that is proven across all scanned markets (`pooled`) can lift a
// market with a short record to medium, and one that loses across markets
// keeps a market from strong.
export const GRADE = { minTrades: 10, solidTrades: 30, recentTrades: 8, pooledTrades: 100 };

function baseQuality({ all, oos, pooled = null }) {
  if (!all || all.n < GRADE.minTrades || !(all.expectancyR > 0) || !(all.profitFactor >= 1.1)) return 'weak';
  const pooledEnough = Boolean(pooled && pooled.n >= GRADE.pooledTrades);
  const pooledGood = pooledEnough && pooled.expectancyR >= 0.05 && pooled.tStat >= 2;
  const pooledBad = pooledEnough && !(pooled.expectancyR > 0);
  const solid = all.n >= GRADE.solidTrades;
  const strongLocal = solid && all.expectancyR >= 0.15 && all.profitFactor >= 1.3 && all.tStat >= 2
    && oos && oos.n >= GRADE.recentTrades && oos.expectancyR > 0;
  if (strongLocal) return pooledBad ? 'medium' : 'strong';
  if (solid && all.tStat >= 1 && !pooledBad) return 'medium';
  if (pooledGood) return 'medium';
  return 'weak';
}

// An edge that lives in one stretch of history is more often luck than skill,
// so a patchy record costs one grade.
export function classifyQuality({ all, oos, consistency: c = null, pooled = null }) {
  const q = baseQuality({ all, oos, pooled });
  if (c && q === 'strong' && c.verdict === 'patchy') return 'medium';
  if (c && q === 'medium' && c.covered >= 3 && c.positive <= 1) return 'weak';
  return q;
}

export function evaluateStrategy(ctx, strategy, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const { trades, open } = backtest(ctx, strategy.fn, o);
  const split = o.startIndex + Math.floor(Math.max(0, ctx.n - o.startIndex) * (1 - o.recentFrac));
  const all = stats(trades);
  const oos = stats(trades.filter((t) => t.entryIndex >= split));
  const c = consistency(trades, o.startIndex, ctx.n);
  const cons = { verdict: c.verdict, positive: c.positive, covered: c.covered };
  return {
    id: strategy.id, all, oos, consistency: cons, quality: classifyQuality({ all, oos, consistency: cons }), trades, open, split,
    meta: { start: o.startIndex, end: ctx.n, split },
  };
}

export function equityCurve(trades) {
  let eq = 0;
  return trades.map((t) => ({ t: t.exitTime, R: (eq += t.R) }));
}
