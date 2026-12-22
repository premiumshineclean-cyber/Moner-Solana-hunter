// Leverage scanner for Phantom Perps markets (Hyperliquid). For each market:
// up to 5000 candles → indicators → every strategy backtested on that market's
// own history (fees included). Then, across the whole scan: each strategy's
// trades pooled over all markets, and whether trading against Bitcoin's trend
// has paid. Only strategies with enough evidence may signal → plan with stop,
// targets, the highest leverage that keeps liquidation 1.5x beyond the stop,
// position size and funding cost. Correlated signals are flagged as one bet.
import { markets, candles as fetchCandles, book, predictedFundings, fundingHistory } from '../data/hyperliquid.js';
import { fundingSummary, crowding, bookContext, hourlyProfile } from './context.js';
import { cached } from '../data/http.js';
import { loadHistory } from '../data/candleStore.js';
import { buildContext, STRATEGIES, activeSignal, htfBias } from '../ta/strategies.js';
import { evaluateStrategy, classifyQuality } from '../ta/backtest.js';
import {
  EVIDENCE, compactTrades, statsFromRows, pooledStats, btcBiasSeries, btcSplit, btcModes, btcRelation, pickSignal, signalClusters, riskBudget,
} from './evidence.js';
import { mmrFromMaxLeverage, maxSafeLeverage, liquidationPrice, positionSize, fundingCost, liqDistancePct, roundPx } from '../ta/risk.js';
import { intervalMs } from '../ta/mtf.js';

export const PHANTOM_FEE_PCT = 0.095; // Phantom builder fee 0.05% + Hyperliquid taker 0.045%, per fill

export const PERP_DEFAULTS = {
  tf: '1h',
  bars: 5000,
  top: 20,
  lookback: 6,
  feePct: PHANTOM_FEE_PCT,
  riskPct: 1,
  accountUsd: 1000,
  levCap: 20,
  maxOpenRiskPct: 3,
  always: ['BTC', 'ETH', 'SOL'],
};

const QUALITY_RANK = { strong: 2, medium: 1, weak: 0 };
const STATUS_RANK = { valid: 3, missed: 1, target: 0, stopped: 0 };

const MISSED_R = 0.75;

// Signals are judged on closed candles. The candle still forming may already
// have touched the stop or the target, and the live price decides whether the
// trade is still worth taking, so a stale signal never becomes a plan.
export function applyLive(signal, price, live = null) {
  if (!signal || (signal.status !== 'valid' && signal.status !== 'missed') || !Number.isFinite(price)) return signal;
  const dir = signal.side === 'long' ? 1 : -1;
  const lo = Math.min(price, Number.isFinite(live?.l) ? live.l : price);
  const hi = Math.max(price, Number.isFinite(live?.h) ? live.h : price);
  const worst = dir === 1 ? lo : hi;
  const best = dir === 1 ? hi : lo;
  if ((worst - signal.stop) * dir <= 0) return { ...signal, status: 'stopped' };
  if ((best - signal.target) * dir >= 0) return { ...signal, status: 'target' };
  const moveR = ((price - signal.price) * dir) / Math.abs(signal.price - signal.stop);
  return { ...signal, moveR, status: moveR >= MISSED_R ? 'missed' : 'valid' };
}

export function perpPlan(sig, { price, maxLeverage, funding, accountUsd, riskPct, levCap, feePct, szDecimals }) {
  // Prices are rounded to what Hyperliquid accepts, so a copied plan can be entered as it is.
  const tick = (x) => roundPx(x, szDecimals);
  const stop = tick(sig.stop);
  const target = tick(sig.target);
  const signalPrice = tick(sig.price);
  const dir = sig.side === 'long' ? 1 : -1;
  const risk = Math.abs(signalPrice - stop);
  const entry = Number.isFinite(price) ? price : signalPrice;
  const riskNow = Math.abs(entry - stop);
  // The entry has to sit between the stop and the target, or there is no trade.
  if (!(risk > 0) || !((entry - stop) * dir > 0) || !((target - entry) * dir > 0)) return null;
  const distR = ((entry - signalPrice) * dir) / risk;
  const mmr = mmrFromMaxLeverage(maxLeverage);
  const safeLev = maxSafeLeverage({ entry, stop, side: sig.side, mmr, maxLeverage });
  const leverage = Math.max(1, Math.min(safeLev, levCap));
  const size = positionSize({ balance: accountUsd, riskPct, entry, stop, leverage, feePct, maxLeverage });
  const feeR = ((feePct / 100) * (entry + target)) / riskNow;
  const liqMax = liquidationPrice({ entry, leverage: maxLeverage, side: sig.side, mmr });
  return {
    side: sig.side,
    entry,
    signalPrice,
    limitEntry: distR > 0.3 ? signalPrice : null,
    distR,
    stop,
    stopPct: (riskNow / entry) * 100,
    target,
    targets: sig.targets.map(tick),
    rrNet: Math.abs(target - entry) / riskNow - feeR,
    feeR,
    maxLeverage,
    safeLeverage: safeLev,
    leverage,
    liq: size.liqPrice,
    liqPct: size.liqDistPct,
    liqAtMax: liqMax,
    liqAtMaxPct: liqDistancePct({ entry, liq: liqMax }),
    liqBeforeStopAtMax: liqDistancePct({ entry, liq: liqMax }) <= (riskNow / entry) * 100,
    size,
    funding8h: Number.isFinite(funding) ? fundingCost({ notional: size.notional, hourlyRate: funding, hours: 8, side: sig.side }) : null,
    fundingApr: Number.isFinite(funding) ? funding * 24 * 365 * 100 : null,
  };
}

function trendOf(ctx, i) {
  const base = ctx.ema21[i] > ctx.ema50[i] && ctx.c[i] > ctx.ema50[i] ? 1 : ctx.ema21[i] < ctx.ema50[i] && ctx.c[i] < ctx.ema50[i] ? -1 : 0;
  return { base, mid: htfBias(ctx, i, 'mid'), high: htfBias(ctx, i, 'high'), midTf: ctx.htf.mid?.tf, highTf: ctx.htf.high?.tf };
}

// One market on its own history: backtests, and each strategy's latest signal.
// Nothing is graded here; that needs the whole scan (finalizeMarket).
export function analyzeBase(market, candles, opts = {}) {
  const o = { ...PERP_DEFAULTS, ...opts };
  if (!candles || candles.length < 300) return { coin: market.coin, market, error: 'سجل الأسعار قصير جداً للتحليل' };
  const ctx = buildContext(candles, o.tf);
  const i = ctx.n - 1;
  const startIndex = Math.min(250, Math.floor(ctx.n * 0.25));
  const evals = {};
  const candidates = {};
  for (const s of STRATEGIES) {
    const e = evaluateStrategy(ctx, s, { startIndex, feePct: o.feePct });
    const tr = compactTrades(e.trades, ctx);
    evals[s.id] = o.detail ? { ...e, tr } : { id: e.id, all: e.all, oos: e.oos, consistency: e.consistency, quality: e.quality, open: e.open, meta: e.meta, tr };
    candidates[s.id] = activeSignal(ctx, i, { lookback: o.lookback, strategies: [s], missedR: MISSED_R });
  }
  const price = Number.isFinite(market.markPx) ? market.markPx : ctx.c[i];
  const out = {
    coin: market.coin,
    market,
    tf: o.tf,
    price,
    change24h: market.prevDayPx > 0 ? (price / market.prevDayPx - 1) * 100 : null,
    trend: trendOf(ctx, i),
    rsi: ctx.rsi[i],
    adx: ctx.adx[i],
    atrPct: (ctx.atr[i] / ctx.c[i]) * 100,
    evals,
    candidates,
    recent: ctx.c.slice(-(EVIDENCE.corrBars + 1)),
    lastClose: ctx.t[i],
    history: { bars: ctx.n, from: ctx.t[0] },
  };
  if (market.coin === 'BTC') out.btcBias = btcBiasSeries(ctx);
  if (o.detail) out.ctx = ctx;
  return out;
}

const blockedByBtc = (o, coin, id) => coin !== 'BTC' && o.btcModes?.byStrategy?.[id]?.mode === 'block';

// Grades with the scan's evidence. When trading against Bitcoin's trend lost
// money for a strategy, those trades are taken out of its record too: the
// record then shows the strategy as it is actually used.
function gradeEvals(base, o) {
  const bias = o.btcBiasByTime;
  for (const [id, e] of Object.entries(base.evals)) {
    if (blockedByBtc(o, base.coin, id) && bias && Array.isArray(e.tr) && e.meta) {
      const keep = e.tr.map(([, dir, t]) => btcRelation(dir, bias.get(t) ?? 0) !== 'against');
      const rows = e.tr.filter((_, k) => keep[k]);
      const s = statsFromRows(rows, e.meta);
      e.btcFiltered = { kept: rows.length, dropped: e.tr.length - rows.length };
      e.all = s.all;
      e.oos = s.oos;
      e.consistency = s.consistency;
      if (Array.isArray(e.trades)) e.trades = e.trades.filter((_, k) => keep[k]);
      e.tr = rows;
    }
    e.pooled = o.pooled?.[id] || null;
    e.quality = classifyQuality({ all: e.all, oos: e.oos, consistency: e.consistency, pooled: e.pooled });
  }
}

// Picks the signal from the strategies that pass, and plans it.
export function finalizeMarket(base, opts = {}, live = null) {
  if (!base || base.error) return base;
  const o = { ...PERP_DEFAULTS, ...opts };
  gradeEvals(base, o);
  const paused = new Set(o.paused || []);
  const btc = base.coin === 'BTC' ? null : (o.btc || base.btc || null);
  if (btc) base.btc = btc;
  const skipped = [];
  const cands = {};
  for (const [id, c] of Object.entries(base.candidates || {})) {
    if (!c || base.evals[id]?.quality === 'weak') continue;
    if (paused.has(id)) { skipped.push({ strategy: id, reason: 'paused' }); continue; }
    if (btc && blockedByBtc(o, base.coin, id) && btcRelation(c.side === 'long' ? 1 : -1, btc.high) === 'against') {
      skipped.push({ strategy: id, reason: 'btc' });
      continue;
    }
    cands[id] = c;
  }
  const signal = applyLive(pickSignal(cands), base.price, live);
  const plan = signal && (signal.status === 'valid' || signal.status === 'missed')
    ? perpPlan(signal, { price: base.price, maxLeverage: base.market.maxLeverage, funding: base.market.funding, szDecimals: base.market.szDecimals, ...o })
    : null;
  return Object.assign(base, { signal, quality: signal ? base.evals[signal.strategy].quality : null, plan, skipped });
}

export function analyzeMarket(market, candles, opts = {}, live = null) {
  return finalizeMarket(analyzeBase(market, candles, opts), opts, live);
}

// Scan-wide evidence from the per-market results (BTC must be among them for the trend split).
export function scanEvidence(bases) {
  const btcBase = bases.find((r) => r.coin === 'BTC' && !r.error && r.btcBias);
  const bias = btcBase?.btcBias || null;
  const split = bias ? btcSplit(bases, bias) : null;
  const modes = split ? btcModes(split) : null;
  const blocked = (r, id, row) => blockedByBtc({ btcModes: modes }, r.coin, id) && btcRelation(row[1], bias.get(row[2]) ?? 0) === 'against';
  const pooled = pooledStats(bases, { exclude: modes ? blocked : null });
  const btc = btcBase ? { high: btcBase.trend.high, highTf: btcBase.trend.highTf } : null;
  return { pooled, btcModes: modes, btcBiasByTime: bias, btc, split };
}

const slimEval = (e) => {
  const { tr, meta, ...rest } = e;
  return rest;
};

export function rankResults(results) {
  const key = (r) => (r.signal
    ? [STATUS_RANK[r.signal.status] ?? 0, QUALITY_RANK[r.quality] ?? 0, r.signal.strength]
    : [-1, 0, 0]);
  return results.slice().sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    for (let k = 0; k < ka.length; k++) if (ka[k] !== kb[k]) return kb[k] - ka[k];
    return (b.market?.dayNtlVlm || 0) - (a.market?.dayNtlVlm || 0);
  });
}

export function loadCandles(coin, tf, bars) {
  return cached(`hlc:${coin}:${tf}:${bars}`, Math.min(60_000, intervalMs(tf) / 4), () => loadHistory({ coin, tf, bars, fetchFn: fetchCandles }));
}

export async function scanPerps({ settings = {}, watch = [], onProgress = () => {} } = {}) {
  const o = { ...PERP_DEFAULTS, ...settings };
  onProgress('جلب أسواق Phantom Perps…');
  const all = (await markets()).filter((m) => !m.delisted && Number.isFinite(m.markPx));
  const pick = new Map();
  for (const c of [...o.always, ...watch]) {
    const m = all.find((x) => x.coin === c);
    if (m) pick.set(c, m);
  }
  for (const m of all.slice().sort((a, b) => (b.dayNtlVlm || 0) - (a.dayNtlVlm || 0))) {
    if (pick.size >= o.top + o.always.length) break;
    pick.set(m.coin, m);
  }
  const bases = [];
  const lives = new Map();
  let k = 0;
  for (const m of pick.values()) {
    k += 1;
    onProgress(`تحليل ${m.coin} (${k}/${pick.size})…`);
    try {
      const { candles, live } = await loadCandles(m.coin, o.tf, o.bars);
      lives.set(m.coin, live);
      bases.push(analyzeBase(m, candles, o));
    } catch (e) {
      bases.push({ coin: m.coin, market: m, error: e.message });
    }
  }
  // Every altcoin carries Bitcoin's trend, which most of them follow.
  const ev = scanEvidence(bases);
  const fo = { ...o, pooled: ev.pooled, btcModes: ev.btcModes, btcBiasByTime: ev.btcBiasByTime, btc: ev.btc };
  const results = bases.map((b) => finalizeMarket(b, fo, lives.get(b.coin)));
  // One request gives every coin's funding on Hyperliquid, Binance and Bybit.
  const pf = await predictedFundings().catch(() => null);
  if (pf) {
    for (const r of results) {
      if (!r.error) r.crowd = crowding({ hlHourly: r.market.funding, venues: pf[r.coin] || [], avg7d: null, premium: r.market.premium });
    }
  }
  const ok = results.filter((r) => !r.error);
  const fundingAvg = ok.length ? ok.reduce((s, r) => s + (r.market.funding || 0), 0) / ok.length : null;
  const clusters = signalClusters(results);
  for (const c of clusters) for (const r of results) if (c.members.includes(r.coin)) r.cluster = c;
  const risk = riskBudget({ results, clusters, riskPct: o.riskPct, maxOpenRiskPct: o.maxOpenRiskPct });
  const bars = ok.map((r) => r.history.bars).sort((a, b) => a - b);
  const medianBars = bars.length ? bars[Math.floor(bars.length / 2)] : 0;
  for (const r of results) {
    delete r.candidates;
    delete r.recent;
    delete r.btcBias;
    if (r.evals) r.evals = Object.fromEntries(Object.entries(r.evals).map(([id, e]) => [id, slimEval(e)]));
  }
  return {
    results: rankResults(results),
    at: Date.now(),
    tf: o.tf,
    fundingAvg,
    universe: all.length,
    pooled: ev.pooled,
    btcFilter: ev.btcModes ? { overall: ev.btcModes.overall, modes: ev.btcModes.byStrategy, split: ev.split.overall } : null,
    clusters,
    risk,
    history: { bars: medianBars, days: Math.round((medianBars * intervalMs(o.tf)) / 86_400_000) },
  };
}

// The scan's evidence in the shape finalizeMarket takes, for one market's detail page.
export function evidenceFromScan(scan, paused = []) {
  if (!scan) return { paused };
  return { pooled: scan.pooled || null, btcModes: scan.btcFilter ? { byStrategy: scan.btcFilter.modes } : null, paused };
}

export async function marketDetail(coin, settings = {}, evidence = {}) {
  const o = { ...PERP_DEFAULTS, ...settings, ...evidence, detail: true };
  const m = (await markets()).find((x) => x.coin === coin);
  if (!m) throw new Error('السوق غير موجود');
  const { candles, live } = await loadCandles(coin, o.tf, o.bars);
  // Bitcoin's trend over the same history, to judge trades against it.
  if (coin !== 'BTC') {
    try {
      const b = await loadCandles('BTC', o.tf, o.bars);
      const bctx = buildContext(b.candles, o.tf);
      o.btcBiasByTime = btcBiasSeries(bctx);
      o.btc = { high: htfBias(bctx, bctx.n - 1, 'high'), highTf: bctx.htf.high?.tf };
    } catch { /* without Bitcoin the market is judged on its own */ }
  }
  const r = analyzeMarket(m, candles, o, live);
  delete r.candidates;
  delete r.recent;
  delete r.btcBias;
  r.live = live;
  try {
    const b = await book(coin);
    const depth = (lv) => lv.slice(0, 10).reduce((s, x) => s + x.px * x.sz, 0);
    const bid = depth(b.bids);
    const ask = depth(b.asks);
    r.book = { bid, ask, imbalance: bid + ask > 0 ? (bid - ask) / (bid + ask) : 0, spreadPct: b.bids[0] && b.asks[0] ? ((b.asks[0].px - b.bids[0].px) / b.bids[0].px) * 100 : null };
  } catch { r.book = null; }
  // Context is optional: each source may fail on its own without hiding the rest.
  const [pf, fh, deep] = await Promise.all([
    predictedFundings().catch(() => null),
    fundingHistory(coin, 7).catch(() => null),
    book(coin, 4).catch(() => null),
  ]);
  const venues = pf?.[coin] || [];
  const funding = fh?.length ? fundingSummary(fh) : null;
  r.context = {
    venues,
    funding,
    crowd: crowding({ hlHourly: m.funding, venues, avg7d: funding?.avg7d ?? null, premium: m.premium }),
    book: deep ? bookContext(deep, r.price) : null,
    hours: hourlyProfile(candles, { tzOffsetMin: -new Date().getTimezoneOffset() }),
  };
  return r;
}
