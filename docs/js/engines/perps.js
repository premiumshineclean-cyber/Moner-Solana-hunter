// Leverage scanner for Phantom Perps markets (Hyperliquid). For each market:
// candles → indicators → every strategy backtested on that market's own
// history (fees included) → only strategies with an edge may signal → plan
// with stop, targets, the highest leverage that keeps liquidation 1.5x beyond
// the stop, position size and funding cost.
import { markets, candles as fetchCandles, book, predictedFundings, fundingHistory } from '../data/hyperliquid.js';
import { fundingSummary, crowding, bookContext, hourlyProfile } from './context.js';
import { cached } from '../data/http.js';
import { buildContext, STRATEGIES, activeSignal, htfBias } from '../ta/strategies.js';
import { evaluateStrategy } from '../ta/backtest.js';
import { mmrFromMaxLeverage, maxSafeLeverage, liquidationPrice, positionSize, fundingCost, liqDistancePct, roundPx } from '../ta/risk.js';
import { intervalMs } from '../ta/mtf.js';

export const PHANTOM_FEE_PCT = 0.095; // Phantom builder fee 0.05% + Hyperliquid taker 0.045%, per fill

export const PERP_DEFAULTS = {
  tf: '1h',
  bars: 1000,
  top: 20,
  lookback: 6,
  feePct: PHANTOM_FEE_PCT,
  riskPct: 1,
  accountUsd: 1000,
  levCap: 20,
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

export function analyzeMarket(market, candles, opts = {}, live = null) {
  const o = { ...PERP_DEFAULTS, ...opts };
  if (!candles || candles.length < 300) return { coin: market.coin, market, error: 'سجل الأسعار قصير جداً للتحليل' };
  const ctx = buildContext(candles, o.tf);
  const i = ctx.n - 1;
  const startIndex = Math.min(250, Math.floor(ctx.n * 0.25));
  const evals = {};
  for (const s of STRATEGIES) {
    const e = evaluateStrategy(ctx, s, { startIndex, feePct: o.feePct });
    evals[s.id] = o.detail ? e : { id: e.id, all: e.all, oos: e.oos, consistency: e.consistency, quality: e.quality, open: e.open };
  }
  const allowed = STRATEGIES.filter((s) => evals[s.id].quality !== 'weak');
  const price = Number.isFinite(market.markPx) ? market.markPx : ctx.c[i];
  const signal = allowed.length ? applyLive(activeSignal(ctx, i, { lookback: o.lookback, strategies: allowed, missedR: MISSED_R }), price, live) : null;
  const plan = signal && (signal.status === 'valid' || signal.status === 'missed')
    ? perpPlan(signal, { price, maxLeverage: market.maxLeverage, funding: market.funding, szDecimals: market.szDecimals, ...o })
    : null;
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
    signal,
    quality: signal ? evals[signal.strategy].quality : null,
    plan,
    lastClose: ctx.t[i],
  };
  if (o.detail) out.ctx = ctx;
  return out;
}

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
  return cached(`hlc:${coin}:${tf}:${bars}`, Math.min(60_000, intervalMs(tf) / 4), () => fetchCandles(coin, tf, bars));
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
  const results = [];
  let k = 0;
  for (const m of pick.values()) {
    k += 1;
    onProgress(`تحليل ${m.coin} (${k}/${pick.size})…`);
    try {
      const { candles, live } = await loadCandles(m.coin, o.tf, o.bars);
      results.push(analyzeMarket(m, candles, o, live));
    } catch (e) {
      results.push({ coin: m.coin, market: m, error: e.message });
    }
  }
  // Every altcoin carries Bitcoin's trend, which most of them follow.
  const btc = results.find((r) => r.coin === 'BTC' && !r.error && r.trend);
  if (btc) for (const r of results) if (r !== btc && !r.error) r.btc = { high: btc.trend.high, highTf: btc.trend.highTf };
  // One request gives every coin's funding on Hyperliquid, Binance and Bybit.
  const pf = await predictedFundings().catch(() => null);
  if (pf) {
    for (const r of results) {
      if (!r.error) r.crowd = crowding({ hlHourly: r.market.funding, venues: pf[r.coin] || [], avg7d: null, premium: r.market.premium });
    }
  }
  const ok = results.filter((r) => !r.error);
  const fundingAvg = ok.length ? ok.reduce((s, r) => s + (r.market.funding || 0), 0) / ok.length : null;
  return { results: rankResults(results), at: Date.now(), tf: o.tf, fundingAvg, universe: all.length };
}

export async function marketDetail(coin, settings = {}) {
  const o = { ...PERP_DEFAULTS, ...settings, detail: true };
  const m = (await markets()).find((x) => x.coin === coin);
  if (!m) throw new Error('السوق غير موجود');
  const { candles, live } = await loadCandles(coin, o.tf, Math.max(o.bars, 2000));
  const r = analyzeMarket(m, candles, o, live);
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
