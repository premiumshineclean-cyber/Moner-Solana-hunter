// A launch's first minutes, drawn from the prices the radar reads every half
// minute: how far it ran, how far it came back, and whether buyers returned.
// The owner's rule is to never buy the green candle and to wait for a 40-60%
// pullback with buying behind it; this is what tells the two apart.
// Pure: the reading and its time come in.

export const TRACE = { keep: 80, minGapMs: 15_000, minPoints: 3 };

const fin = (x) => typeof x === 'number' && Number.isFinite(x);

// Adds the launch's current market reading. The first price and the highest
// and lowest since are kept apart, so thinning old points loses nothing.
export function noteTrace(l, now) {
  const m = l?.market;
  if (!m || !(m.priceUsd > 0)) return l;
  const tr = (l.trace ||= { first: { t: now, p: m.priceUsd }, hi: { t: now, p: m.priceUsd }, lo: { t: now, p: m.priceUsd }, pts: [] });
  const last = tr.pts[tr.pts.length - 1];
  if (last && now - last.t < TRACE.minGapMs) return l;
  tr.pts.push({ t: now, p: m.priceUsd, b: m.buysM5 || 0, s: m.sellsM5 || 0, v: m.volM5 || 0 });
  if (m.priceUsd > tr.hi.p) tr.hi = { t: now, p: m.priceUsd };
  if (m.priceUsd < tr.lo.p) tr.lo = { t: now, p: m.priceUsd };
  if (tr.pts.length > TRACE.keep) tr.pts.splice(0, tr.pts.length - TRACE.keep);
  return l;
}

export const LAUNCH_STAGE_AR = {
  zone: 'رجعت للمنطقة والشراء رجع معها',
  zoneQuiet: 'رجعت للمنطقة بس الشراء لسا ما رجع',
  base: 'السعر ثابت من لحظة الإطلاق',
  wait: 'قريبة من قمتها: استنى تصحيح 40-60%',
  chasing: 'طايرة هلق: لا تلحق الشمعة الخضراء',
  broken: 'خسرت أغلب صعودها: الزخم انكسر',
  unknown: 'لسا ما في قراءات كافية لشكل السعر',
};

export function traceShape(l) {
  const tr = l?.trace;
  const pts = tr?.pts || [];
  const last = pts[pts.length - 1];
  if (!last || pts.length < TRACE.minPoints) return { stage: 'unknown', text: LAUNCH_STAGE_AR.unknown, n: pts.length };
  const off = (tr.hi.p - last.p) / tr.hi.p;
  const riseX = last.p / tr.first.p;
  const peakX = tr.hi.p / tr.first.p;
  const prev = pts[pts.length - 2];
  const back = pts[Math.max(0, pts.length - 4)];
  const buyShare = last.b + last.s >= 8 ? last.b / (last.b + last.s) : null;
  const demand = back.b + back.s > 0 ? (last.b + last.s) / (back.b + back.s) : null;
  const turning = last.p > prev.p;
  let stage;
  if (off > 0.68) stage = 'broken';
  else if (peakX < 1.35 && off < 0.25) stage = 'base';
  else if (off >= 0.35) stage = buyShare !== null && buyShare >= 0.55 && turning ? 'zone' : 'zoneQuiet';
  else if (off < 0.12 && riseX >= 1.6) stage = 'chasing';
  else stage = 'wait';
  return {
    stage,
    text: LAUNCH_STAGE_AR[stage],
    n: pts.length,
    price: last.p,
    first: tr.first.p,
    hi: tr.hi.p,
    offHighPct: off * 100,
    riseX,
    peakX,
    buyShare,
    demand,
    spanMs: last.t - tr.first.t,
  };
}

// Where to trade the shape: in on a 40-60% pullback from the high, out 30%
// under the entry, first profit back at the high.
export function traceLevels(shape, price = shape?.price) {
  const px = shape?.price > 0 ? shape.price : price;
  if (!(px > 0)) return null;
  const pulled = shape?.hi > 0 && shape.peakX >= 1.35;
  const lo = pulled ? shape.hi * 0.4 : null;
  const hi = pulled ? shape.hi * 0.6 : null;
  const entry = pulled && px > hi ? (lo + hi) / 2 : px;
  const targets = [];
  if (pulled && fin(shape.hi) && shape.hi / entry >= 1.2 && shape.hi / entry < 1.9) targets.push({ px: shape.hi, x: shape.hi / entry, text: 'القمة السابقة: أول مقاومة' });
  targets.push({ px: entry * 2, x: 2, text: 'عند 2x اسحب رأس مالك' }, { px: entry * 4, x: 4, text: 'عند 4x بيع ربع كمان' });
  return { entry, lo, hi, now: px, stop: entry * 0.7, stopPct: 30, targets, rr: (targets[0].px - entry) / (entry * 0.3) };
}
