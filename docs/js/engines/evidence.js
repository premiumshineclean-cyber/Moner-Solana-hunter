// Evidence across a whole scan, so no market is judged on a handful of trades:
// - every strategy's backtest pooled over all scanned markets
// - whether trading against Bitcoin's big trend has paid, measured on the trades
// - the active signal among the strategies that pass
// - which valid signals are really the same bet (correlated prices, same side)
//
// Trades travel as compact rows [R, dir, signalTime, entryIndex].
import { statsR, consistency } from '../ta/backtest.js';
import { htfBias } from '../ta/strategies.js';

export const EVIDENCE = { btcMinTrades: 30, minCorr: 0.75, corrBars: 200 };

export function compactTrades(trades, ctx) {
  return (trades || []).map((t) => [t.R, t.side === 'long' ? 1 : -1, ctx.t[t.signalIndex] ?? null, t.entryIndex]);
}

// all / recent / walk-forward stats of a strategy from its rows.
export function statsFromRows(rows, meta) {
  const list = rows || [];
  const c = consistency(list.map((r) => ({ R: r[0], entryIndex: r[3] })), meta.start, meta.end);
  return {
    all: statsR(list.map((r) => r[0])),
    oos: statsR(list.filter((r) => r[3] >= meta.split).map((r) => r[0])),
    consistency: { verdict: c.verdict, positive: c.positive, covered: c.covered },
  };
}

export function pooledStats(results, { exclude = null } = {}) {
  const by = {};
  for (const r of results || []) {
    if (!r || r.error || !r.evals) continue;
    for (const [id, e] of Object.entries(r.evals)) {
      if (!e || !Array.isArray(e.tr)) continue;
      const list = (by[id] ||= []);
      for (const row of e.tr) if (!exclude || !exclude(r, id, row)) list.push(row[0]);
    }
  }
  return Object.fromEntries(Object.entries(by).map(([id, rs]) => [id, statsR(rs)]));
}

// Bitcoin's big-picture trend (+1 up, -1 down, 0 neither) at every candle time.
export function btcBiasSeries(ctx) {
  const m = new Map();
  for (let i = 0; i < ctx.n; i++) m.set(ctx.t[i], htfBias(ctx, i, 'high'));
  return m;
}

export const btcRelation = (dir, bias) => (!bias ? 'neutral' : bias === dir ? 'with' : 'against');

export function btcSplit(results, biasByTime) {
  const buckets = () => ({ with: [], against: [], neutral: [] });
  const overall = buckets();
  const by = {};
  for (const r of results || []) {
    if (!r || r.error || !r.evals || r.coin === 'BTC') continue;
    for (const [id, e] of Object.entries(r.evals)) {
      for (const row of e?.tr || []) {
        const rel = btcRelation(row[1], biasByTime?.get(row[2]) ?? 0);
        overall[rel].push(row[0]);
        (by[id] ||= buckets())[rel].push(row[0]);
      }
    }
  }
  const st = (b) => ({ with: statsR(b.with), against: statsR(b.against), neutral: statsR(b.neutral) });
  return { overall: st(overall), byStrategy: Object.fromEntries(Object.entries(by).map(([id, b]) => [id, st(b)])) };
}

// block: trades against Bitcoin's trend lost money over enough trades, so those
// signals are dropped. allow: they made money. warn: too few trades to tell.
// A strategy with too few against-trades of its own follows all strategies together.
export function btcModes(split, minN = EVIDENCE.btcMinTrades) {
  const decide = (s) => (s.against.n < minN ? null : s.against.expectancyR > 0 ? 'allow' : 'block');
  const overall = decide(split.overall) || 'warn';
  const byStrategy = {};
  for (const [id, s] of Object.entries(split.byStrategy)) {
    const own = decide(s);
    const src = own ? s : split.overall;
    byStrategy[id] = { mode: own || overall, basis: own ? 'strategy' : 'overall', against: src.against, with: src.with };
  }
  return { overall, byStrategy };
}

// The most recent candidate among the allowed strategies; ties go to the strongest.
export function pickSignal(candidates, allowed = () => true) {
  const list = Object.values(candidates || {}).filter((c) => c && allowed(c.strategy));
  if (!list.length) return null;
  const top = Math.max(...list.map((c) => c.index));
  const at = list.filter((c) => c.index === top).sort((a, b) => b.strength - a.strength);
  return { ...at[0], agreeing: at.map((c) => c.strategy) };
}

export function logReturns(closes) {
  const out = [];
  for (let i = 1; i < (closes || []).length; i++) {
    const a = closes[i - 1];
    const b = closes[i];
    out.push(a > 0 && b > 0 ? Math.log(b / a) : NaN);
  }
  return out;
}

export function pearson(a, b) {
  const n = Math.min(a.length, b.length);
  const x = [];
  const y = [];
  for (let i = 0; i < n; i++) {
    const u = a[a.length - n + i];
    const v = b[b.length - n + i];
    if (Number.isFinite(u) && Number.isFinite(v)) { x.push(u); y.push(v); }
  }
  if (x.length < 3) return null;
  const mx = x.reduce((s, v) => s + v, 0) / x.length;
  const my = y.reduce((s, v) => s + v, 0) / y.length;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < x.length; i++) {
    sxy += (x[i] - mx) * (y[i] - my);
    sxx += (x[i] - mx) ** 2;
    syy += (y[i] - my) ** 2;
  }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : null;
}

const QRANK = { strong: 2, medium: 1, weak: 0 };
const isLive = (r) => r?.signal?.status === 'valid' && r.plan;

// Groups of valid signals on the same side whose prices move together: taking
// all of them is one bet with several times the risk. Best signal first.
export function signalClusters(results, { minCorr = EVIDENCE.minCorr, bars = EVIDENCE.corrBars } = {}) {
  const live = (results || []).filter((r) => isLive(r) && Array.isArray(r.recent) && r.recent.length > 10);
  const rets = live.map((r) => logReturns(r.recent.slice(-(bars + 1))));
  const parent = live.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const links = [];
  for (let i = 0; i < live.length; i++) {
    for (let j = i + 1; j < live.length; j++) {
      if (live[i].signal.side !== live[j].signal.side || live[i].lastClose !== live[j].lastClose) continue;
      const c = pearson(rets[i], rets[j]);
      if (c !== null && c >= minCorr) { parent[find(i)] = find(j); links.push([i, j, c]); }
    }
  }
  const groups = new Map();
  live.forEach((_, i) => { const k = find(i); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(i); });
  const score = (r) => [QRANK[r.quality] ?? 0, r.evals?.[r.signal.strategy]?.all?.expectancyR ?? 0];
  const out = [];
  for (const idx of groups.values()) {
    if (idx.length < 2) continue;
    const members = idx.map((i) => live[i]).sort((a, b) => {
      const sa = score(a);
      const sb = score(b);
      return sb[0] - sa[0] || sb[1] - sa[1];
    });
    const set = new Set(idx);
    const cs = links.filter(([i, j]) => set.has(i) && set.has(j)).map((l) => l[2]);
    out.push({ side: members[0].signal.side, members: members.map((r) => r.coin), pick: members[0].coin, corr: cs.reduce((s, v) => s + v, 0) / cs.length });
  }
  return out;
}

// How many separate bets the valid signals are, and how many positions the
// open-risk cap allows at the user's risk per trade.
export function riskBudget({ results, clusters = [], riskPct = 1, maxOpenRiskPct = 3 }) {
  const valid = (results || []).filter(isLive);
  const clustered = new Set(clusters.flatMap((c) => c.members));
  const independent = clusters.length + valid.filter((r) => !clustered.has(r.coin)).length;
  const totalIfAll = valid.length * riskPct;
  return {
    signals: valid.length,
    independent,
    totalIfAll,
    cap: maxOpenRiskPct,
    overCap: totalIfAll > maxOpenRiskPct,
    maxPositions: riskPct > 0 ? Math.max(0, Math.floor(maxOpenRiskPct / riskPct + 1e-9)) : 0,
  };
}
