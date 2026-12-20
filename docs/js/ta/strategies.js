// Signal strategies for the leverage scanner. Every function reads only bars
// 0..i of the context (indicators are causal and higher-timeframe values come
// from bars that had closed by bar i), so a signal never changes when future
// candles arrive. tests/strategies-backtest.test.mjs enforces this.

import {
  ema, rsi, atr, adx, bollinger, donchian, supertrend, macd, relVolume, percentRank, vwap, lowest, highest,
} from './indicators.js';
import { aggregate, closedHtfIndex, intervalMs } from './mtf.js';
import { rTargets } from './risk.js';

export const MIN_STOP_ATR = 1;
export const MAX_STOP_ATR = 3;
// The two higher timeframes each base timeframe confirms against.
export const HTF_MAP = {
  '5m': ['30m', '2h'],
  '15m': ['1h', '4h'],
  '30m': ['2h', '8h'],
  '1h': ['4h', '1d'],
  '4h': ['1d', '1w'],
};
const TF_LABEL = {
  '5m': '5 دقائق', '15m': '15 دقيقة', '30m': '30 دقيقة', '1h': 'الساعة', '2h': 'الساعتين', '4h': '4 ساعات', '8h': '8 ساعات', '1d': 'اليومي', '1w': 'الأسبوعي',
};
export const tfLabel = (tf) => TF_LABEL[tf] || tf;
const fin = Number.isFinite;
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

export function buildContext(candles, tf = '15m') {
  const n = candles.length;
  const t = new Array(n);
  const o = new Array(n);
  const h = new Array(n);
  const l = new Array(n);
  const c = new Array(n);
  const v = new Array(n);
  for (let i = 0; i < n; i++) {
    const k = candles[i];
    t[i] = k.t; o[i] = k.o; h[i] = k.h; l[i] = k.l; c[i] = k.c; v[i] = k.v;
  }
  const dx = adx(h, l, c, 14);
  const bb = bollinger(c, 20, 2);
  const dc = donchian(h, l, 20);
  const st = supertrend(h, l, c, 10, 3);
  const ctx = {
    tf, n, candles, t, o, h, l, c, v,
    ema21: ema(c, 21),
    ema50: ema(c, 50),
    ema200: ema(c, 200),
    rsi: rsi(c, 14),
    atr: atr(h, l, c, 14),
    adx: dx.adx,
    pdi: dx.plusDI,
    mdi: dx.minusDI,
    bbMid: bb.mid,
    bbUp: bb.upper,
    bbLo: bb.lower,
    bbWidth: bb.width,
    bbWidthRank: percentRank(bb.width, 120),
    dcUp: dc.upper,
    dcLo: dc.lower,
    stLine: st.line,
    stDir: st.dir,
    macdHist: macd(c).hist,
    relVol: relVolume(v, 20),
    vwap: vwap(candles),
    low10: lowest(l, 10),
    high10: highest(h, 10),
    htf: {},
  };
  const [midTf, highTf] = HTF_MAP[tf] || ['4h', '1d'];
  for (const [level, tfH] of [['mid', midTf], ['high', highTf]]) {
    if (intervalMs(tfH) <= intervalMs(tf)) continue;
    const bars = aggregate(candles, tf, tfH);
    const closes = bars.map((b) => b.c);
    ctx.htf[level] = {
      tf: tfH,
      bars,
      idx: closedHtfIndex(candles, tf, bars, tfH),
      ema21: ema(closes, 21),
      ema50: ema(closes, 50),
    };
  }
  return ctx;
}

// +1 up, -1 down, 0 neutral/unknown, judged on the last closed higher-timeframe bar.
// level is 'mid' or 'high' (for 15m candles: 1h and 4h).
export function htfBias(ctx, i, level) {
  const H = ctx.htf[level];
  if (!H) return 0;
  const k = H.idx[i];
  if (k < 0 || !fin(H.ema21[k])) return 0;
  const cl = H.bars[k].c;
  const e21 = H.ema21[k];
  const e50 = H.ema50[k];
  if (fin(e50)) {
    if (cl > e21 && e21 > e50) return 1;
    if (cl < e21 && e21 < e50) return -1;
    return 0;
  }
  return cl > e21 ? 1 : cl < e21 ? -1 : 0;
}

function rangePos(ctx, i) {
  const r = ctx.h[i] - ctx.l[i];
  return r > 0 ? (ctx.c[i] - ctx.l[i]) / r : 0.5;
}

function finalize(ctx, i, { strategy, dir, stopRaw, reasons, score, targetR }) {
  const price = ctx.c[i];
  const a = ctx.atr[i];
  if (!fin(price) || !fin(a) || a <= 0 || !fin(stopRaw)) return null;
  const dist = clamp((price - stopRaw) * dir, MIN_STOP_ATR * a, MAX_STOP_ATR * a);
  const side = dir === 1 ? 'long' : 'short';
  const stop = price - dir * dist;
  return {
    strategy,
    side,
    time: ctx.t[i],
    price,
    stop,
    target: price + dir * dist * targetR,
    targets: rTargets(price, stop, side, [1, 2, 3]),
    targetR,
    atr: a,
    reasons,
    strength: clamp(Math.round(score), 0, 100),
  };
}

const up = (dir) => dir === 1;
const htfNames = (ctx) => ({ mid: tfLabel(ctx.htf.mid?.tf), high: tfLabel(ctx.htf.high?.tf) });

function trendPullback(ctx, i) {
  if (i < 60) return null;
  const { c, o, h, l, ema21, ema50, adx: A, atr: AT } = ctx;
  const R = ctx.rsi;
  if (!fin(ema50[i]) || !fin(A[i]) || !fin(R[i]) || !fin(AT[i])) return null;
  const b1 = htfBias(ctx, i, 'mid');
  const b4 = htfBias(ctx, i, 'high');
  for (const dir of [1, -1]) {
    if (b1 !== dir || b4 === -dir) continue;
    const aligned = up(dir) ? ema21[i] > ema50[i] && c[i] > ema50[i] : ema21[i] < ema50[i] && c[i] < ema50[i];
    if (!aligned || A[i] < 18) continue;
    let touched = false;
    for (let j = i - 2; j <= i; j++) {
      if (up(dir) ? l[j] <= ema21[j] + 0.1 * AT[j] : h[j] >= ema21[j] - 0.1 * AT[j]) touched = true;
    }
    const reclaimed = up(dir) ? c[i] > ema21[i] && c[i] > o[i] : c[i] < ema21[i] && c[i] < o[i];
    const rsiOk = up(dir) ? R[i] >= 40 && R[i] <= 65 : R[i] >= 35 && R[i] <= 60;
    if (!touched || !reclaimed || !rsiOk) continue;
    const swing = up(dir) ? Math.min(ctx.low10[i], ema50[i]) : Math.max(ctx.high10[i], ema50[i]);
    const tf = htfNames(ctx);
    const reasons = [
      `الاتجاه على فريم ${tf.mid} ${up(dir) ? 'صاعد' : 'هابط'}`,
      up(dir) ? 'ارتداد إلى متوسط EMA21 ثم إغلاق فوقه' : 'ارتداد إلى متوسط EMA21 ثم إغلاق تحته',
    ];
    let score = 55;
    if (b4 === dir) { score += 15; reasons.push(`فريم ${tf.high} ${up(dir) ? 'صاعد' : 'هابط'} أيضاً`); }
    if (A[i] >= 25) { score += 10; reasons.push(`قوة الاتجاه ADX ${A[i].toFixed(0)}`); }
    if (ctx.relVol[i] >= 1.3) { score += 8; reasons.push('حجم تداول أعلى من المعتاد'); }
    if (up(dir) ? ctx.macdHist[i] > ctx.macdHist[i - 1] : ctx.macdHist[i] < ctx.macdHist[i - 1]) score += 5;
    return finalize(ctx, i, {
      strategy: 'trend_pullback', dir, stopRaw: swing - dir * 0.3 * AT[i], reasons, score, targetR: 2,
    });
  }
  return null;
}

function squeezeBreakout(ctx, i) {
  if (i < 140) return null;
  const { c, atr: AT, dcUp, dcLo, bbWidthRank, relVol } = ctx;
  if (!fin(AT[i]) || !fin(dcUp[i - 1]) || !fin(dcLo[i - 1])) return null;
  let tightest = Infinity;
  for (let j = i - 12; j < i; j++) if (fin(bbWidthRank[j])) tightest = Math.min(tightest, bbWidthRank[j]);
  if (!(tightest <= 20) || !(relVol[i] >= 1.3)) return null;
  const b1 = htfBias(ctx, i, 'mid');
  const b4 = htfBias(ctx, i, 'high');
  const pos = rangePos(ctx, i);
  for (const dir of [1, -1]) {
    const broke = up(dir) ? c[i] > dcUp[i - 1] : c[i] < dcLo[i - 1];
    const strongClose = up(dir) ? pos >= 0.6 : pos <= 0.4;
    if (!broke || !strongClose || b1 === -dir) continue;
    const stopRaw = up(dir)
      ? Math.max(ctx.low10[i], c[i] - 2 * AT[i])
      : Math.min(ctx.high10[i], c[i] + 2 * AT[i]);
    const reasons = [
      'انضغاط في نطاق بولينجر قبل الحركة',
      up(dir) ? 'إغلاق فوق أعلى قمة لآخر 20 شمعة' : 'إغلاق تحت أدنى قاع لآخر 20 شمعة',
      `حجم التداول ×${relVol[i].toFixed(1)} من المعتاد`,
    ];
    let score = 55;
    if (b1 === dir) { score += 12; reasons.push(`فريم ${htfNames(ctx).mid} يدعم ${up(dir) ? 'الصعود' : 'الهبوط'}`); }
    if (b4 === dir) score += 8;
    if (relVol[i] >= 2) score += 10;
    return finalize(ctx, i, { strategy: 'squeeze_breakout', dir, stopRaw, reasons, score, targetR: 2 });
  }
  return null;
}

function rangeReversion(ctx, i) {
  if (i < 60) return null;
  const { c, o, h, l, atr: AT, adx: A, bbLo, bbUp } = ctx;
  const R = ctx.rsi;
  if (!fin(A[i]) || !(A[i] < 22) || !fin(bbLo[i - 1]) || !fin(R[i - 1]) || !fin(AT[i])) return null;
  const b4 = htfBias(ctx, i, 'high');
  for (const dir of [1, -1]) {
    if (b4 === -dir) continue;
    const pierced = up(dir) ? l[i] < bbLo[i] || l[i - 1] < bbLo[i - 1] : h[i] > bbUp[i] || h[i - 1] > bbUp[i - 1];
    const back = up(dir) ? c[i] > bbLo[i] && c[i] > o[i] : c[i] < bbUp[i] && c[i] < o[i];
    const turning = up(dir)
      ? Math.min(R[i], R[i - 1]) <= 35 && R[i] > R[i - 1]
      : Math.max(R[i], R[i - 1]) >= 65 && R[i] < R[i - 1];
    if (!pierced || !back || !turning) continue;
    const extreme = up(dir) ? Math.min(l[i], l[i - 1]) : Math.max(h[i], h[i - 1]);
    const reasons = [
      `سوق عرضي بدون اتجاه قوي (ADX ${A[i].toFixed(0)})`,
      up(dir) ? 'لمس الحد السفلي لبولينجر ثم عاد للداخل' : 'لمس الحد العلوي لبولينجر ثم عاد للداخل',
      `RSI ${R[i].toFixed(0)} ${up(dir) ? 'يرتد من التشبع البيعي' : 'يرتد من التشبع الشرائي'}`,
    ];
    let score = 50;
    if (b4 === dir) score += 10;
    if (up(dir) ? R[i - 1] <= 28 : R[i - 1] >= 72) score += 10;
    if (ctx.relVol[i] >= 1.3) score += 5;
    return finalize(ctx, i, {
      strategy: 'range_reversion', dir, stopRaw: extreme - dir * 0.5 * AT[i], reasons, score, targetR: 1.5,
    });
  }
  return null;
}

function supertrendMomentum(ctx, i) {
  if (i < 60) return null;
  const { c, stDir, stLine, macdHist, adx: A, atr: AT, ema50 } = ctx;
  const dir = stDir[i];
  if ((dir !== 1 && dir !== -1) || stDir[i - 1] !== -dir) return null;
  if (!fin(stLine[i]) || !fin(A[i]) || !fin(AT[i]) || !fin(macdHist[i]) || !fin(ema50[i])) return null;
  const momentum = up(dir) ? macdHist[i] > 0 : macdHist[i] < 0;
  const diOk = up(dir) ? ctx.pdi[i] > ctx.mdi[i] : ctx.mdi[i] > ctx.pdi[i];
  const sideOfMean = up(dir) ? c[i] > ema50[i] : c[i] < ema50[i];
  const b1 = htfBias(ctx, i, 'mid');
  if (!momentum || !diOk || !sideOfMean || A[i] < 18 || b1 === -dir) return null;
  const reasons = [
    up(dir) ? 'انقلاب سوبرترند إلى صاعد' : 'انقلاب سوبرترند إلى هابط',
    up(dir) ? 'زخم MACD إيجابي والمشترون أقوى (+DI)' : 'زخم MACD سلبي والبائعون أقوى (-DI)',
    up(dir) ? 'السعر فوق متوسط EMA50' : 'السعر تحت متوسط EMA50',
  ];
  let score = 55;
  if (b1 === dir) { score += 12; reasons.push(`فريم ${htfNames(ctx).mid} ${up(dir) ? 'صاعد' : 'هابط'}`); }
  if (htfBias(ctx, i, 'high') === dir) score += 8;
  if (A[i] >= 25) score += 8;
  if (ctx.relVol[i] >= 1.5) score += 5;
  return finalize(ctx, i, {
    strategy: 'supertrend_momentum', dir, stopRaw: stLine[i] - dir * 0.2 * AT[i], reasons, score, targetR: 2,
  });
}

export const STRATEGIES = [
  {
    id: 'trend_pullback',
    name: 'ارتداد مع الاتجاه',
    about: 'يدخل مع الاتجاه الأكبر بعد تصحيح إلى متوسط EMA21.',
    fn: trendPullback,
  },
  {
    id: 'squeeze_breakout',
    name: 'اختراق بعد انضغاط',
    about: 'ينتظر هدوء التذبذب ثم يدخل مع أول اختراق بحجم تداول مرتفع.',
    fn: squeezeBreakout,
  },
  {
    id: 'range_reversion',
    name: 'ارتداد من أطراف النطاق',
    about: 'في السوق العرضي يشتري قرب القاع ويبيع قرب القمة، بهدف قريب.',
    fn: rangeReversion,
  },
  {
    id: 'supertrend_momentum',
    name: 'زخم سوبرترند',
    about: 'يدخل عند انقلاب سوبرترند إذا أكده الزخم واتجاه الفريم الأكبر.',
    fn: supertrendMomentum,
  },
];

export const strategyById = (id) => STRATEGIES.find((s) => s.id === id);

export function evaluateAt(ctx, i, strategies = STRATEGIES) {
  const out = [];
  for (const s of strategies) {
    const sig = s.fn(ctx, i);
    if (sig) out.push(sig);
  }
  return out;
}

// Most recent signal within `lookback` bars and what price has done since.
// status: valid (still actionable), stopped, target, missed (moved too far to chase).
export function activeSignal(ctx, i = ctx.n - 1, { lookback = 16, strategies = STRATEGIES, missedR = 0.75 } = {}) {
  for (let s = i; s >= Math.max(1, i - lookback); s--) {
    const found = evaluateAt(ctx, s, strategies);
    if (!found.length) continue;
    found.sort((a, b) => b.strength - a.strength);
    const sig = found[0];
    const dir = sig.side === 'long' ? 1 : -1;
    const risk = Math.abs(sig.price - sig.stop);
    let status = 'valid';
    for (let j = s + 1; j <= i; j++) {
      if (dir === 1 ? ctx.l[j] <= sig.stop : ctx.h[j] >= sig.stop) { status = 'stopped'; break; }
      if (dir === 1 ? ctx.h[j] >= sig.target : ctx.l[j] <= sig.target) { status = 'target'; break; }
    }
    const moveR = ((ctx.c[i] - sig.price) * dir) / risk;
    if (status === 'valid' && moveR >= missedR) status = 'missed';
    return { ...sig, index: s, barsAgo: i - s, status, moveR, agreeing: found.map((f) => f.strategy) };
  }
  return null;
}
