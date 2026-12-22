// The recommendation for launches and leverage trades. Their points come from
// their own records (the radar's score, the backtest); this adds what every
// trade gets: how complete the data is, ceilings nothing else can make up for,
// one plain recommendation, the explosive potential and the levels.
import { fact, confidenceOf, confidenceCap } from './quality.js';
import { MEME_FACTORS, tally, verdictOf, sides, finishExplosive, staleCap, PRICE_FRESH_MS, RISK_AR } from './score.js';
import { checklist, devBuyPct, bondingProgress } from './radar.js';
import { traceShape, traceLevels } from './launchTrace.js';
import { crowdFit } from './context.js';

const MIN = 60_000;
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const p0 = (x) => `${Math.round(x)}%`;

// What each factor is called where the learned weights are shown.
const NAMES = {
  meme: Object.fromEntries(Object.entries(MEME_FACTORS).map(([k, v]) => [k, v.ar])),
  launch: { radar: 'تقييم الرادار', check: 'بنود الفحص', fresh: 'عمر الإطلاق', warn: 'تحذيرات الرادار', trace: 'أول الدقايق', market: 'السوق العام' },
  perp: { quality: 'قوة الاستراتيجية', oos: 'نتيجة آخر فترة', sample: 'حجم السجل', rr: 'العائد للمخاطرة', trend: 'الاتجاه الأكبر', crowd: 'التمويل', cluster: 'تكرار نفس الرهان', late: 'التأخر عن الإشارة', paper: 'السجل الوهمي', market: 'السوق العام' },
};
export const factorAr = (kind, key) => NAMES[kind]?.[key] || key;

// --- launches --------------------------------------------------------------------

export function launchConfidence(l, { now, regime = null } = {}) {
  const fz = l.forensics && !l.forensics.error && !l.forensics.tooMany && !l.forensics.running ? l.forensics : null;
  const cAt = fz?.checkedAt ?? now;
  const screened = l.safety && !l.safety.error && !l.safety.running && l.safety.level && l.safety.level !== 'incomplete';
  const sAt = l.safety?.checkedAt ?? now;
  const chain = (ok, shelf) => (fz && ok ? fact(1, 'chain', cAt, shelf) : screened ? fact(1, 'rugcheck', sAt, 'slow') : null);
  const m = l.market;
  const shape = traceShape(l);
  return confidenceOf([
    { key: 'links', ar: 'الروابط', weight: 8, fact: l.metaStatus === 'ok' || m?.links?.length ? fact(1, 'radar', l.createdAt, 'fixed') : null },
    { key: 'devBuy', ar: 'شراء المطوّر', weight: 9, fact: Number.isFinite(devBuyPct(l)) ? fact(1, 'radar', l.createdAt, 'fixed') : chain(Number.isFinite(fz?.devBoughtPct), 'fixed') },
    { key: 'devSold', ar: 'بيع المطوّر', weight: 12, fact: chain(fz?.devSold === true || fz?.devSold === false, 'slow') },
    { key: 'creator', ar: 'سجل المطوّر اليوم', weight: 6, fact: l.seen === 'created' ? fact(1, 'radar', l.createdAt, 'fixed') : null },
    { key: 'bundle', ar: 'المحافظ المجمّعة', weight: 16, fact: chain(fz && !(fz.bundlePartial ?? fz.partial), 'fixed') },
    { key: 'snipers', ar: 'القنّاصون', weight: 8, fact: chain(fz && !(fz.sniperPartial ?? fz.partial), 'fixed') },
    { key: 'top10', ar: 'أعلى 10 حاملين', weight: 14, fact: chain(Number.isFinite(fz?.top10Pct), 'slow') },
    { key: 'market', ar: 'السعر والتداول', weight: 14, fact: m?.priceUsd > 0 ? fact(1, 'dexscreener', m.at ?? now) : null },
    { key: 'trace', ar: 'شكل السعر', weight: 9, fact: shape.stage !== 'unknown' ? fact(1, 'dexscreener', m?.at ?? now) : null },
    { key: 'regime', ar: 'حالة السوق', weight: 4, fact: regime ? fact(1, 'hyperliquid', regime.at, 'scan') : null },
  ], { now });
}

const LAUNCH_STAGE_PTS = { zone: 6, base: 1, wait: 0, zoneQuiet: -2, chasing: -8, broken: -12, unknown: -3 };
const LAUNCH_STAGE_CAP = { wait: 54, zoneQuiet: 54, chasing: 45, broken: 30, unknown: 54, base: 72 };

// The radar reads a launch's price every half minute; one silent for this long
// may already be somewhere else.
const LAUNCH_FRESH_MS = 5 * MIN;

// Points for the launch's first minutes, added to the radar's score.
export function tracePart(l) {
  const shape = traceShape(l);
  const notes = [shape.text];
  let pts = LAUNCH_STAGE_PTS[shape.stage];
  if (shape.demand >= 1.4) { pts += 2; notes.push('الطلب عم يزيد'); } else if (shape.demand !== null && shape.demand <= 0.5) { pts -= 3; notes.push('الطلب عم يخف'); }
  if (shape.stage === 'zone') notes.unshift(`نزلت ${p0(shape.offHighPct)} عن قمتها`);
  return { part: { key: 'trace', name: 'أول الدقايق', label: notes.slice(0, 2).join('، '), pts: clamp(pts, -12, 8), src: 'dexscreener', at: l.market?.at ?? null }, shape };
}

export function launchExplosive(l, shape, { regime = null } = {}) {
  const m = l.market;
  const mcap = m?.mcapUsd;
  const tx = m ? m.buysM5 + m.sellsM5 : 0;
  const bs = tx ? m.buysM5 / tx : 0;
  const prog = bondingProgress(l);
  const links = [l.meta?.twitter, l.meta?.telegram, l.meta?.website].filter(Boolean).length;
  const boost = clamp(Number(l.trend?.boost) || 0, 0, 8);
  return finishExplosive([
    mcap < 30e3 ? [14, 'لسا بأول المنحنى: مجالها واسع'] : mcap < 70e3 ? [11, 'لسا قبل التخرّج'] : null,
    prog >= 0.2 && prog < 0.7 ? [8, `ماشية على المنحنى (${p0(prog * 100)})`] : prog >= 0.7 && prog < 1 ? [6, 'قرب التخرّج: حدث بيحرّك السعر'] : null,
    tx >= 60 && bs >= 0.6 ? [16, `طلب قوي: ${m.buysM5} شراء بآخر 5 دقايق`] : tx >= 25 && bs >= 0.6 ? [9, `الشراء غالب: ${m.buysM5} مقابل ${m.sellsM5}`] : tx < 10 ? [-10, 'ما في طلب واضح'] : bs < 0.45 ? [-8, 'البيع غالب'] : null,
    m?.volM5 >= 10e3 ? [8, 'حجم كبير بأول الدقايق'] : m?.volM5 >= 5e3 ? [5, 'حجم جيد بأول الدقايق'] : null,
    shape.demand >= 1.4 ? [6, 'الطلب عم يزيد'] : null,
    links >= 3 ? [6, 'عنده تويتر وتيليجرام وموقع'] : links === 0 ? [-6, 'ما في مجتمع وراها'] : null,
    boost ? [boost * 2.5, `على ترند عالمي «${l.trend.term}»`] : null,
    l.smartBuys?.length ? [10, 'محفظة من قائمتك اشترت'] : null,
    shape.riseX >= 4 ? [-12, `طلعت ${shape.riseX.toFixed(1)}x من أول قراءة: جزء من الانفجار راح`] : null,
    regime ? [clamp(regime.score * 0.06, -5, 5), regime.score > 0 ? 'السوق العام مساعد' : 'السوق العام ضدها'] : null,
  ], 15);
}

export function judgeLaunch(l, parts, { now = Date.now(), regime = null, weights = null, max = 80, shape = traceShape(l) } = {}) {
  const conf = launchConfidence(l, { now, regime });
  const items = checklist(l);
  const failed = items.filter((c) => c.ok === false);
  const unknown = items.filter((c) => c.ok === null);
  const fz = l.forensics;
  const red = [];
  if (fz?.devSold === true) red.push({ key: 'devSold', cap: 20, text: 'المطوّر باع حصته' });
  if ((l.flags || []).some((x) => x.level === 'danger')) red.push({ key: 'danger', cap: 20, text: l.flags.find((x) => x.level === 'danger').text });
  // What the radar warns about this one (a famous coin's ticker, a link to
  // someone's tweet, a second coin today by the same developer) is not made up
  // for by other merits. A failed item already says it louder.
  const warned = failed.length ? null : (l.flags || []).find((x) => x.level === 'warn' && !x.about);
  const cc = confidenceCap(conf.pct);
  const back = shape.stage === 'wait' || shape.stage === 'chasing' ? 'بتصير مناسبة إذا نزلت 40-60% عن قمتها ورجع الشراء'
    : shape.stage === 'zoneQuiet' ? 'بتصير مناسبة لما يرجع الشراء يغلب البيع'
      : shape.stage === 'unknown' ? 'استنى دقيقتين تلاتة ليبين شكل السعر' : '';
  const caps = [
    ...red.map((x) => ({ key: x.key, cap: x.cap, text: x.text })),
    failed.length ? { key: 'failed', cap: 45, text: `فشلت بالفحص: ${failed.slice(0, 2).map((c) => c.text).join('، ')}`, need: 'في إطلاقات أنظف منها' } : null,
    warned ? { key: 'warned', cap: 54, text: `تحذير: ${warned.text.split(/[:(]/)[0].trim()}`, need: 'في إطلاقات أنظف منها' } : null,
    unknown.length ? { key: 'unknown', cap: 54, text: `الفحص مش كامل: ${unknown.length} من ${items.length} بنود مش معروفة`, need: 'استنى يكتمل فحص السلسلة' } : null,
    LAUNCH_STAGE_CAP[shape.stage] ? { key: 'stage', cap: LAUNCH_STAGE_CAP[shape.stage], text: shape.text, need: back } : null,
    cc < 100 ? { key: 'confidence', cap: cc, text: `الثقة بالبيانات ${conf.pct}% بس`, need: 'استنى بيانات أكمل' } : null,
    regime?.score <= -50 ? { key: 'market', cap: 58, text: 'السوق العام نازل بقوة' } : null,
    staleCap(l.market?.at, now, LAUNCH_FRESH_MS, 'استنى الرادار يقرأ سعرها من جديد'),
  ];
  const t = tally(parts, { base: 0, weights, caps, max });
  return {
    ...t,
    confidence: conf,
    red,
    verdict: verdictOf({ score: t.score, confidence: conf, red, caps, need: back, ...sides(t.parts, 'trace', 'warn') }),
    risk: { level: red.length || failed.length || conf.pct < 55 ? 'extreme' : 'high', ar: RISK_AR[red.length || failed.length || conf.pct < 55 ? 'extreme' : 'high'] },
    explosive: launchExplosive(l, shape, { regime }),
    levels: traceLevels(shape, l.market?.priceUsd),
    stage: shape.stage,
    stageText: shape.text,
  };
}

// --- leverage trades ----------------------------------------------------------------

export function perpConfidence(r, ev, { now, scanAt = now, regime = null } = {}) {
  const at = scanAt || now;
  const n = ev?.all?.n || 0;
  const o = ev?.oos?.n || 0;
  const enough = (x, full) => ({ ...fact(1, 'hyperliquid', at, 'scan'), w: x > 0 ? Math.min(1, Math.sqrt(x / full)) : 0.01 });
  return confidenceOf([
    { key: 'price', ar: 'السعر الحي', weight: 20, fact: fact(1, 'hyperliquid', at, 'scan') },
    { key: 'history', ar: 'عدد صفقات الباكتست', weight: 30, fact: n ? enough(n, 100) : null },
    { key: 'oos', ar: 'التجربة خارج التدريب', weight: 28, fact: o ? enough(o, 20) : null },
    { key: 'pooled', ar: 'نتيجتها على كل الأسواق', weight: 7, fact: ev?.pooled?.n ? enough(ev.pooled.n, 200) : null },
    { key: 'crowd', ar: 'التمويل', weight: 5, fact: r?.crowd ? fact(1, 'hyperliquid', at, 'scan') : null },
    { key: 'regime', ar: 'حالة السوق', weight: 10, fact: regime || r?.btc || r?.trend ? fact(1, 'hyperliquid', at, 'scan') : null },
  ], { now });
}

// How much a leverage trade can move: its volatility, a crowded side that can
// be squeezed out, and a breakout from a tight range.
export function perpExplosive(r, side, strategy, regime = null) {
  const fit = crowdFit(side, r.crowd);
  const dir = side === 'long' ? 1 : -1;
  return finishExplosive([
    r.atrPct > 0 ? [clamp(r.atrPct * 14, 4, 30), `حركتها ${r.atrPct.toFixed(1)}% بالشمعة`] : null,
    strategy === 'squeeze_breakout' ? [14, 'طالعة من انضغاط: الحركة بتيجي بعده'] : null,
    fit === 'against' ? [r.crowd.level === 'extreme' ? 20 : 12, 'الجهة التانية مزدحمة: ممكن تنعصر'] : fit === 'with' ? [-8, 'جهتك مزدحمة'] : null,
    r.adx >= 30 ? [6, 'الاتجاه قوي'] : r.adx < 18 ? [-4, 'الاتجاه ضعيف'] : null,
    r.trend?.high === dir && r.trend?.mid === dir ? [6, 'كل الإطارات مع بعض'] : null,
    regime ? [clamp(regime.score * 0.05 * dir, -4, 4), 'السوق العام معها'] : null,
  ], 18);
}

export function judgePerp(r, parts, { ev = {}, plan, lev = null, now = Date.now(), scanAt = null, regime = null, weights = null, max = 100 } = {}) {
  const side = plan.side || r.signal.side;
  const at = scanAt || now;
  const conf = perpConfidence(r, ev, { now, scanAt: at, regime });
  const age = now - at;
  const oos = ev.oos;
  const red = [];
  if (plan.safeLeverage < 2) red.push({ key: 'lev', cap: 45, text: 'الوقف بعيد كتير: ما في رافعة آمنة لهالخطة' });
  const cc = confidenceCap(conf.pct);
  const caps = [
    ...red.map((x) => ({ key: x.key, cap: x.cap, text: x.text })),
    age > PRICE_FRESH_MS ? { key: 'stale', cap: 54, text: `الإشارة من فحص عمره ${Math.round(age / MIN)} دقيقة`, need: 'اكبس اصطاد لتتحدّث' } : null,
    r.cluster?.pick && r.cluster.pick !== r.coin ? { key: 'cluster', cap: 54, text: `نفس رهان ${r.cluster.pick}: خد وحدة بس`, need: `ادخل ${r.cluster.pick} بدالها` } : null,
    plan.rrNet < 1 ? { key: 'rr', cap: 50, text: `العائد بعد الرسوم ${plan.rrNet.toFixed(1)} من المخاطرة بس`, need: 'استنى سعر دخول أقرب للوقف' } : null,
    oos?.n >= 8 && oos.expectancyR < 0 ? { key: 'oos', cap: 54, text: 'الاستراتيجية خسرت بآخر فترة ما تدرّبت عليها', need: 'استنى ترجع تربح على الورق' } : null,
    cc < 100 ? { key: 'confidence', cap: cc, text: `الثقة بالبيانات ${conf.pct}% بس`, need: 'استنى سجل أطول' } : null,
  ];
  const t = tally(parts, { base: 0, weights, caps, max });
  const fit = crowdFit(side, r.crowd);
  const level = red.length ? 'extreme' : r.quality === 'strong' && plan.stopPct < 3.5 && plan.safeLeverage >= 5 && !(fit === 'with' && r.crowd.level === 'extreme') ? 'medium' : 'high';
  return {
    ...t,
    confidence: conf,
    red,
    verdict: verdictOf({ score: t.score, confidence: conf, red, caps, ...sides(t.parts) }),
    risk: { level, ar: RISK_AR[level] },
    explosive: perpExplosive(r, side, r.signal.strategy, regime),
    levels: {
      entry: Number.isFinite(plan.limitEntry) ? plan.limitEntry : plan.entry,
      now: plan.entry,
      stop: plan.stop,
      stopPct: plan.stopPct,
      targets: (plan.targets || []).map((px, i) => ({ px, r: i + 1 })),
      target: plan.target,
      rr: plan.rrNet,
      best: lev?.pick || null,
    },
  };
}
