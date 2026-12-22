// The scoring core. A trade earns or loses points factor by factor from a low
// base, then ceilings apply: things no other merit can make up for, such as an
// unfinished safety screen, a price above the entry zone or thin data. The
// result is one score out of 100, a plain recommendation, what is holding it
// back, the levels to trade it at, and a separate explosive-potential figure.
// Pure: facts, plan, market and clock come in; nothing here is a promise.
import { val } from './facts.js';
import { fieldName } from './memeSafety.js';
import { FAMOUS_TICKERS, normKey } from './radar.js';
import { confidenceCap, CONFIDENCE_AR, SOURCES } from './quality.js';
import { regimeSpotPts } from './regime.js';
import { price as pxText, count, duration, COINS } from '../ui/format.js';

export const SCORE_BASE = 30;
// Below this a trade is not called suitable, whatever else it has.
export const ENTER_MIN = 55;
// Below this the data behind a trade is too thin to recommend it.
export const CONFIDENT_MIN = 55;
// A price older than this is no price to enter at, however complete the rest:
// holders and locks barely move in an hour, a meme's price does.
export const PRICE_FRESH_MS = 15 * 60_000;
export const staleCap = (at, now, maxMs = PRICE_FRESH_MS, need = 'اكبس اصطاد لتتحدّث الأسعار') => (at > 0 && now - at > maxMs
  ? { key: 'stale', cap: 54, text: `آخر سعر عنا من ${duration(now - at)}`, need } : null);

export const VERDICTS = {
  enter: { ar: 'مناسبة للدخول' },
  wait: { ar: 'غير مناسبة حالياً' },
  risky: { ar: 'عالية المخاطر' },
};
export const verdictAr = (key) => (Object.hasOwn(VERDICTS, key) ? VERDICTS[key].ar : VERDICTS.wait.ar);
// The recommendation of a pick. One from an older server carries none: its
// score decides, as it did there.
export const verdictKey = (p) => {
  const key = p?.verdict?.key;
  return typeof key === 'string' && Object.hasOwn(VERDICTS, key) ? key : Number(p?.score) >= ENTER_MIN ? 'enter' : 'wait';
};

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const r1 = (x) => Math.round(x * 10) / 10;
const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const k$ = (x) => (x >= 1e6 ? `${(x / 1e6).toFixed(1)} مليون$` : x >= 1000 ? `${Math.round(x / 1000)} ألف$` : `${Math.round(x)}$`);
const p0 = (x) => `${Math.round(x)}%`;
const n0 = (x) => Math.round(x).toLocaleString('en-US');

// --- the meme factors -----------------------------------------------------------
// Each one: its name, its range of points, and what the facts say.

export const MEME_FACTORS = {
  liquidity: { ar: 'السيولة', min: -14, max: 8 },
  holders: { ar: 'توزيع المحافظ', min: -12, max: 7 },
  authority: { ar: 'السكّ والتجميد', min: -12, max: 4 },
  lp: { ar: 'قفل السيولة', min: -12, max: 6 },
  flow: { ar: 'التداول الحقيقي', min: -14, max: 10 },
  dev: { ar: 'المطوّر', min: -14, max: 5 },
  start: { ar: 'العمر والبداية', min: -12, max: 7 },
  market: { ar: 'السوق العام', min: -7, max: 5 },
  trend: { ar: 'الترند', min: 0, max: 7 },
  entry: { ar: 'مكان الدخول', min: -12, max: 12 },
  social: { ar: 'المجتمع', min: -4, max: 3 },
};

// A factor from its notes: points summed inside its range, worded by the
// strongest note on the side it ended on, then what speaks against it, or a
// second one when nothing does.
function build(key, notes, f = null, known = true) {
  const def = MEME_FACTORS[key];
  const list = notes.filter(Boolean);
  const pts = clamp(list.reduce((s, x) => s + x[0], 0), def.min, def.max);
  const side = pts >= 0 ? 1 : -1;
  const rank = (a, b) => Math.abs(b[0]) - Math.abs(a[0]);
  const same = list.filter((x) => x[1] && x[0] * side >= 0).sort(rank).map((x) => x[1]);
  const other = list.filter((x) => x[1] && x[0] * side < 0).sort(rank).map((x) => x[1]);
  const label = other.length && same.length ? `${same[0]}، بس ${other[0]}` : (same.length ? same : other).slice(0, 2).join('، ');
  return { key, name: def.ar, pts: r1(pts), label, known, src: f?.src || null, at: f?.at || null, conflict: Boolean(f?.conflict) };
}

function liquidity(F) {
  if (F.curve) return build('liquidity', [[0, 'السيولة على منحنى pump.fun: ما بتنسحب، بس الخروج منها ضيّق']], F.price);
  const exit = val(F, 'exitLiq');
  if (!fin(exit)) return build('liquidity', [[-7, 'السيولة مش معروفة']], null, false);
  const liq = val(F, 'liq');
  const mcap = val(F, 'mcap');
  const chg = val(F, 'liqChg');
  const stated = F.exitLiq.assumed ? `السيولة ${k$(exit * 2)}` : `سيولة خروج حقيقية ${k$(exit)}`;
  return build('liquidity', [
    [exit >= 100e3 ? 6 : exit >= 40e3 ? 4 : exit >= 20e3 ? 2 : exit >= 10e3 ? 0 : exit >= 5e3 ? -5 : -9, stated],
    !F.exitLiq.assumed && fin(liq) && exit < liq * 0.3 ? [-5, 'أغلب السيولة المعلنة من العملة نفسها مش من SOL'] : null,
    fin(liq) && mcap > 0 && liq / mcap < 0.02 ? [-4, `السيولة ${((liq / mcap) * 100).toFixed(1)}% من القيمة السوقية بس: أي بيع بيهبّط السعر`] : null,
    chg <= -30 ? [-10, `السيولة نزلت ${p0(-chg)} بآخر ساعة`] : chg <= -12 ? [-5, `السيولة نزلت ${p0(-chg)} بآخر ساعة`] : chg >= 10 ? [2, `السيولة زادت ${p0(chg)} بآخر ساعة`] : null,
  ], F.exitLiq);
}

function holders(F) {
  const top = val(F, 'top10');
  const one = val(F, 'maxHolder');
  const n = val(F, 'holders');
  const up = val(F, 'holderChg');
  const day = val(F, 'holderChgDay');
  const cl = val(F, 'cluster');
  const ins = val(F, 'insiders');
  return build('holders', [
    !fin(top) ? [-5, 'توزيع المحافظ مش معروف'] : [top <= 12 ? 4 : top <= 20 ? 2 : top <= 25 ? -2 : top <= 30 ? -5 : -10, `أعلى 10 محافظ معهم ${p0(top)}`],
    one >= 5 ? [-3, `محفظة وحدة معها ${one.toFixed(1)}%`] : fin(one) && one < 2.5 ? [1, `أكبر محفظة ${one.toFixed(1)}% بس`] : null,
    n >= 2000 ? [2, `${n0(n)} حامل`] : n >= 500 ? [1, `${n0(n)} حامل`] : n < 100 ? [-4, `${n0(n)} حامل بس`] : n < 200 ? [-2, `${n0(n)} حامل بس`] : null,
    up >= 5 ? [2, `الحاملين زادوا ${p0(up)} بساعة`] : up <= -3 ? [-3, `الحاملين نقصوا ${p0(-up)} بساعة`] : null,
    day <= -8 ? [-2, `الحاملين نقصوا ${p0(-day)} بيوم`] : null,
    cl >= 5 ? [-4, `محافظ مرتبطة ببعض معها ${p0(cl)}`] : null,
    ins > 10 ? [-3, `المطّلعون معهم ${p0(ins)}`] : null,
  ], F.top10, fin(top));
}

function authority(F) {
  const m = val(F, 'mintRevoked');
  const z = val(F, 'freezeRevoked');
  if (m === false || z === false) return build('authority', [[-12, m === false ? 'المطوّر لسا بيقدر يطبع عملات جديدة' : 'المطوّر لسا بيقدر يجمّد عملاتك']], m === false ? F.mintRevoked : F.freezeRevoked);
  if (m === undefined || z === undefined) return build('authority', [[-6, `ما تأكدنا من ${m === undefined ? 'إلغاء السكّ' : 'إلغاء التجميد'}`]], null, false);
  return build('authority', [[4, F.mintRevoked.src === 'chain' ? 'السكّ والتجميد ملغيين (مؤكد من السلسلة)' : 'السكّ والتجميد ملغيين']], F.mintRevoked);
}

const MONTHS = ['شهر', 'شهرين', 'أشهر', 'شهر'];
const YEARS = ['سنة', 'سنتين', 'سنين', 'سنة'];
const POINTS = ['نقطة وحدة', 'نقطتين', 'نقاط', 'نقطة'];
const daysAr = (d) => (d < 60 ? duration(Math.max(d, 1 / 24) * 86_400_000) : d < 730 ? count(Math.round(d / 30), MONTHS) : count(Math.round(d / 365), YEARS));

function lpFactor(F) {
  if (F.curve) return build('lp', [[2, 'المطوّر ما بيقدر يسحب السيولة قبل التخرّج']], F.price);
  const pct = val(F, 'lpPct');
  const d = val(F, 'lpDays');
  if (!fin(pct)) return build('lp', [[-6, 'قفل السيولة مش معروف']], null, false);
  if (pct < 50) return build('lp', [[-12, `السيولة مقفولة ${p0(pct)} بس: بتنسحب بأي لحظة`]], F.lpPct);
  if (pct < 90) return build('lp', [[-6, `السيولة مقفولة ${p0(pct)}: الباقي بينسحب`]], F.lpPct);
  if (!fin(d)) return build('lp', [[6, `السيولة ${p0(pct)} محروقة أو مقفولة بدون تاريخ فك`]], F.lpPct);
  if (d <= 0) return build('lp', [[-12, 'قفل السيولة انتهى']], F.lpPct);
  return build('lp', [[d >= 90 ? 5 : d >= 30 ? 3 : d >= 7 ? 0 : -8, `السيولة مقفولة ${p0(pct)} لمدة ${daysAr(d)}`]], F.lpPct);
}

function flow(F) {
  const uniq = val(F, 'uniqueBuys');
  const bs = val(F, 'buyerShare');
  const tbs = val(F, 'txBuyShare');
  const tx = val(F, 'txH1');
  const org = val(F, 'organic');
  const lab = val(F, 'organicLabel');
  const buyers = val(F, 'buyers');
  const mcap = val(F, 'mcap');
  const h1 = val(F, 'vol_h1');
  const m5 = val(F, 'vol_m5');
  const d1 = val(F, 'vol_h24');
  const turn = mcap > 0 ? h1 / mcap : NaN;
  const accel = h1 > 0 ? (m5 * 12) / h1 : NaN;
  const known = fin(uniq) || fin(bs) || fin(org) || fin(tbs);
  const src = F.uniqueBuys || F.organic || F.txBuyShare || null;
  if (!known) return build('flow', [[-7, 'ما في بيانات كافية عن المشترين']], null, false);
  return build('flow', [
    uniq >= 0.6 ? [3, `${n0(buyers)} محفظة مختلفة اشترت بآخر ساعة`] : uniq >= 0.4 ? [1, `${n0(buyers)} محفظة مختلفة اشترت بآخر ساعة`] : uniq < 0.2 ? [-6, `نفس المحافظ عم تشتري مرات كتير (${p0(uniq * 100)} فريدة): غالباً بوتات`] : null,
    fin(bs) ? (bs >= 0.58 ? [3, `المشترون أكتر من البياعين (${p0(bs * 100)})`] : bs <= 0.42 ? [-4, `البياعين أكتر من المشترين (${p0((1 - bs) * 100)})`] : null)
      : tbs >= 0.6 ? [2, `الشراء ${p0(tbs * 100)} من الصفقات`] : tbs <= 0.42 ? [-3, `البيع غالب: الشراء ${p0(tbs * 100)} من الصفقات`] : null,
    org >= 0.5 ? [2, `${p0(org * 100)} من الحجم تداول حقيقي`] : org >= 0.3 ? [1, `${p0(org * 100)} من الحجم تداول حقيقي`] : org < 0.1 ? [-5, `${p0(org * 100)} بس من الحجم حقيقي: الباقي بوتات`] : null,
    lab === 'high' ? [1, 'Jupiter بيصنّف تداولها حقيقي'] : lab === 'low' ? [-3, 'Jupiter بيصنّف تداولها ضعيف الجودة'] : null,
    tx < 30 ? [-4, `${n0(tx)} صفقة بس بآخر ساعة`] : turn >= 0.25 ? [2, `حجم الساعة ${p0(turn * 100)} من قيمتها`] : turn < 0.02 ? [-3, 'التداول خفيف على قيمتها'] : null,
    d1 > 3 * mcap && !(org >= 0.3) ? [-5, 'حجم اليوم أضعاف قيمتها: احتمال تداول وهمي'] : null,
    accel >= 1.5 ? [2, 'الحجم عم يتسارع بآخر 5 دقايق'] : accel <= 0.35 ? [-2, 'الحجم عم يهدا'] : null,
  ], src);
}

function dev(F) {
  if (val(F, 'devSold') === true) return build('dev', [[-14, 'المطوّر باع حصته']], F.devSold);
  const pct = val(F, 'devPct');
  const n = val(F, 'devLaunches');
  const rugs = val(F, 'devRugs');
  return build('dev', [
    rugs > 0 ? [-14, `سجل المطوّر فيه سحب سيولة قبل هيك (${count(rugs, COINS)})`] : rugs === 0 ? [1, 'ما في سحب سيولة بسجل المطوّر'] : null,
    !fin(pct) ? [-3, 'حصة المطوّر مش معروفة'] : [pct <= 1 ? 2 : pct <= 5 ? 1 : pct <= 8 ? -4 : -10, `المطوّر معه ${pct < 0.1 ? 'أقل من 0.1' : pct.toFixed(1)}%`],
    n >= 5 ? [-5, `المطوّر أطلق ${count(n, COINS)}`] : n >= 2 ? [-1, `المطوّر أطلق ${count(n, COINS)}`] : fin(n) ? [1, 'أول عملة للمطوّر'] : null,
  ], F.devPct || F.devLaunches, fin(pct) || fin(n));
}

function start(F, now) {
  const born = val(F, 'createdAt');
  const min = fin(born) ? (now - born) / 60_000 : NaN;
  const b = val(F, 'bundled');
  const bought = val(F, 'bundleBought');
  const sn = val(F, 'snipers');
  const ageText = `عمرها ${duration(min * 60_000)}`;
  return build('start', [
    !fin(min) ? [-1, 'عمرها مش معروف'] : min < 30 ? [-5, `${ageText}: وقت القنّاصين`] : min < 360 ? [0, ageText] : min < 1440 ? [1, ageText] : min <= 20160 ? [3, `${ageText}: نجت من أول يوم`] : [0, ageText],
    !fin(b) ? [-4, 'المحافظ المجمّعة (Bundles) مش معروفة'] : b < 3 ? (bought >= 5 ? [bought >= 10 ? 0 : 1, `البندل اشترى ${p0(bought)} بالبداية وضل معه ${b.toFixed(1)}% (باع أو نقل الباقي)`] : [3, `المحافظ المجمّعة معها ${b.toFixed(1)}% بس`]) : b < 10 ? [-3, `المحافظ المجمّعة معها ${b.toFixed(1)}%`] : [-12, `المحافظ المجمّعة معها ${b.toFixed(1)}%: بتقدر تبيع دفعة وحدة`],
    sn > 15 ? [-4, `القنّاصون أخدوا ${p0(sn)} بأول البلوكات`] : fin(sn) && sn <= 5 ? [1, 'قنّاصين قلال بالبداية'] : null,
  ], F.bundled || F.createdAt, fin(b));
}

function market(regime) {
  if (!regime) return build('market', [[0, 'حالة السوق العام مش معروفة']], null, false);
  return build('market', [[regimeSpotPts(regime), `${regime.ar}: ${regime.parts[0]?.text || ''}`]], { src: 'hyperliquid', at: regime.at });
}

function trendFactor(trend, tags = []) {
  const b = clamp(Number(trend?.boost) || 0, 0, 8);
  return build('trend', [
    b && trend?.term ? [b * 0.75, `على ترند عالمي «${trend.term}»`] : null,
    tags.includes('trending') ? [1, 'ضمن الرائج على GeckoTerminal'] : null,
    tags.includes('cto') ? [1, 'المجتمع استلمها (CTO)'] : null,
  ]);
}

const ENTRY_PTS = { zone: 12, zoneQuiet: 4, wait: -2, deep: -6, chasing: -10, broken: -12, unknown: -6, avoid: -12 };
function entry(plan) {
  const st = plan?.stage || 'unknown';
  const rr = plan?.levels1?.rr;
  return build('entry', [
    [ENTRY_PTS[st] ?? -6, st === 'unknown' ? 'ما في شارت كافي: منطقة الدخول مش معروفة' : plan.stageText],
    st === 'zone' && rr < 1 ? [-6, `الهدف الأول أقرب من الوقف (${rr.toFixed(1)}): الصفقة ما بتستاهل`] : st === 'zone' && rr >= 2 ? [0, `العائد للمخاطرة ${rr.toFixed(1)}`] : null,
  ], { src: 'geckoterminal', at: plan?.at || null }, st !== 'unknown');
}

function social(m) {
  const n = (m.socials?.length || 0) + (m.websites?.length || 0);
  if (!m.pair?.info && !n) return build('social', [[-2, 'ما في روابط تواصل على DexScreener']], null, false);
  return build('social', [n >= 2 ? [3, 'عندها موقع وحسابات تواصل'] : n === 1 ? [1, 'عندها رابط تواصل واحد'] : [-4, 'بدون أي حساب تواصل']], { src: 'dexscreener', at: m.pair?.fetchedAt || null });
}

export function memeFactors(m, { now, regime = null } = {}) {
  const F = m.facts;
  return [liquidity(F), holders(F), authority(F), lpFactor(F), flow(F), dev(F), start(F, now), market(regime), trendFactor(m.trend, m.tags), entry(m.plan), social(m)];
}

// --- ceilings and red lines -------------------------------------------------------

const STAGE_CAP = {
  wait: [54, 'السعر فوق منطقة الدخول'],
  zoneQuiet: [54, 'السعر بالمنطقة بس الحجم لسا ضعيف'],
  deep: [50, 'السعر تحت منطقة الدخول'],
  chasing: [45, 'السعر طاير هلق: لا تلحق الشمعة الخضراء'],
  unknown: [50, 'منطقة الدخول مش معروفة'],
  broken: [30, 'كسرت قاع الموجة'],
};

// Facts that make a coin dangerous on their own.
export function redLines(F, screen = null) {
  const out = [];
  const add = (key, cap, text) => out.push({ key, cap, text });
  if (screen?.level === 'avoid') add('screen', 20, screen.ar?.hard_red_flags?.[0] || 'فشلت في الفحص الأمني');
  if (!F) return out;
  if (val(F, 'devSold') === true) add('devSold', 25, 'المطوّر باع حصته');
  if (val(F, 'sus') === true) add('sus', 35, 'Jupiter مصنّفها مشبوهة');
  if (val(F, 'liqChg') <= -30) add('drain', 30, `السيولة عم تنسحب: نزلت ${p0(-val(F, 'liqChg'))} بساعة`);
  const d = val(F, 'lpDays');
  if (fin(d) && d <= 1) add('unlock', 35, d <= 0 ? 'قفل السيولة انتهى' : `السيولة بتنفك بعد ${daysAr(d)}`);
  if (val(F, 'exitLiq') < 5000) add('thin', 40, `سيولة الخروج ${k$(val(F, 'exitLiq'))} بس: ما بتقدر تطلع بسعرك`);
  return out;
}

// --- the tally ---------------------------------------------------------------------

export const WEIGHT_MIN = 0.5;
export const WEIGHT_MAX = 1.5;
export const weightOf = (weights, key) => {
  const w = Number(weights?.[key]);
  return w > 0 ? clamp(w, WEIGHT_MIN, WEIGHT_MAX) : 1;
};

// Points on a base, then the lowest ceiling that binds. `caps` are kept with
// the result, lowest first, so the screen can say what is holding it back.
export function tally(factors, { base = SCORE_BASE, weights = null, caps = [], max = 100 } = {}) {
  const parts = factors.map((f) => ({ ...f, pts: r1(f.pts * weightOf(weights, f.key)) }));
  const raw = clamp(base + parts.reduce((s, p) => s + p.pts, 0), 0, 100);
  const limits = caps.filter((c) => c && c.cap < raw).sort((a, b) => a.cap - b.cap);
  const score = Math.round(Math.min(raw, max, ...limits.map((c) => c.cap)));
  // The points before any learned weight: what the outcomes are learned from.
  const points = Object.fromEntries(factors.map((f) => [f.key, r1(f.pts)]));
  return { score, raw: Math.round(raw), parts, limits, points };
}

// One word on what to do, why, and what would change it. Suitable needs the
// score, the data behind it and no red line; a red line or data too thin to
// judge is high risk; the rest is not now, for the ceilings below the entry
// score first, then for what cost it the most points.
export function verdictOf({ score, confidence = null, red = [], caps = [], good = [], weak = [], enterMin = ENTER_MIN, need = '' }) {
  const thin = confidence && confidence.pct < 40;
  if (red.length || thin) {
    return {
      key: 'risky',
      ar: VERDICTS.risky.ar,
      why: red.length ? red.slice(0, 2).map((x) => x.text) : [`البيانات قليلة (${confidence.pct}%)${confidence.missing.length ? `: ما عرفنا ${confidence.missing.slice(0, 2).map((x) => x.ar).join(' و')}` : ''}`],
      need: red.length ? 'ابعد عنها، في فرص غيرها' : 'استنى لحد ما تكتمل البيانات',
    };
  }
  if (score >= enterMin && !(confidence && confidence.pct < CONFIDENT_MIN)) {
    return { key: 'enter', ar: VERDICTS.enter.ar, why: good.slice(0, 2), need: '' };
  }
  const block = caps.filter((c) => c && c.cap < enterMin).sort((a, b) => a.cap - b.cap);
  const why = [...block.map((x) => x.text), ...weak].slice(0, 2);
  return {
    key: 'wait',
    ar: VERDICTS.wait.ar,
    why: why.length ? why : [`الدرجة ${score}، وأقل درجة للدخول ${enterMin}`],
    need: block.find((x) => x.need)?.need || need || (score < enterMin ? `لسا ناقصها ${count(enterMin - score, POINTS)} لتصير مناسبة` : ''),
  };
}

// The parts that helped and those that hurt, strongest first, in words. `skip`
// names the parts a ceiling already speaks for.
export const sides = (parts, ...skip) => ({
  good: parts.filter((p) => p.pts > 0).sort((a, b) => b.pts - a.pts).map((p) => p.label),
  weak: parts.filter((p) => p.pts < 0 && !skip.includes(p.key)).sort((a, b) => a.pts - b.pts).map((p) => p.label),
});

// The nearer half of the plan: where to enter, where it is wrong, where to
// take profit first, and what that pays for the risk.
export function spotLevels(plan, price) {
  const entryPx = plan?.entry;
  if (!(entryPx > 0) || !(plan.stop > 0) || !(plan.stop < entryPx)) return null;
  const targets = (plan.targets || []).filter((t) => t.px > entryPx);
  return {
    entry: entryPx,
    lo: plan.zone?.lo ?? null,
    hi: plan.zone?.hi ?? null,
    now: price > 0 ? price : null,
    stop: plan.stop,
    stopPct: (1 - plan.stop / entryPx) * 100,
    targets,
    rr: targets.length ? (targets[0].px - entryPx) / (entryPx - plan.stop) : null,
  };
}

// --- explosive potential ---------------------------------------------------------------
// How much room and fuel a coin has for a sharp move up, apart from how safe it
// is. Not a probability: the server measures what each level did afterwards.

export const EXPLOSIVE_AR = { high: 'عالية', medium: 'متوسطة', low: 'منخفضة' };
export const explosiveLevel = (s) => (s >= 65 ? 'high' : s >= 40 ? 'medium' : 'low');

export function finishExplosive(notes, base = 20) {
  const list = notes.filter(Boolean);
  const score = Math.round(clamp(base + list.reduce((s, x) => s + x[0], 0), 0, 100));
  const level = explosiveLevel(score);
  const why = list.filter((x) => (level === 'low' ? x[0] < 0 : x[0] > 0) && x[1]).sort((a, b) => Math.abs(b[0]) - Math.abs(a[0])).slice(0, 3).map((x) => x[1]);
  return { score, level, ar: EXPLOSIVE_AR[level], why };
}

export function memeExplosive(m, { regime = null } = {}) {
  const F = m.facts;
  const mcap = val(F, 'mcap');
  const h1 = val(F, 'vol_h1');
  const h6 = val(F, 'vol_h6');
  const m5 = val(F, 'vol_m5');
  const c1 = val(F, 'chg_h1');
  const c24 = val(F, 'chg_h24');
  const liq = val(F, 'liq');
  const accel = h1 > 0 ? (m5 * 12) / h1 : NaN;
  const wave = h6 > 0 ? (h1 * 6) / h6 : NaN;
  const up = val(F, 'holderChg');
  const uniq = val(F, 'uniqueBuys');
  const boost = clamp(Number(m.trend?.boost) || 0, 0, 8);
  return finishExplosive([
    mcap < 100e3 ? [18, `قيمتها صغيرة (${k$(mcap)}): مجالها واسع`] : mcap < 500e3 ? [14, `قيمتها ${k$(mcap)}: مجالها واسع`] : mcap < 2e6 ? [8, `قيمتها ${k$(mcap)}`] : mcap > 10e6 ? [-8, `قيمتها كبيرة (${k$(mcap)}): صعب تتضاعف بسرعة`] : null,
    accel >= 2 ? [14, 'الحجم عم ينفجر بآخر 5 دقايق'] : accel >= 1.3 ? [8, 'الحجم عم يتسارع'] : accel <= 0.5 ? [-8, 'الحجم عم يهدا'] : null,
    wave >= 1.5 ? [8, 'هالساعة أقوى من الساعات اللي قبلها'] : wave <= 0.5 ? [-6, 'الاهتمام عم يخف من ساعات'] : null,
    uniq >= 0.6 ? [8, 'المشترون محافظ مختلفة'] : uniq < 0.2 ? [-8, 'نفس المحافظ عم تشتري'] : null,
    up >= 5 ? [10, `الحاملين زادوا ${p0(up)} بساعة`] : up >= 2 ? [5, `الحاملين زادوا ${p0(up)} بساعة`] : up < 0 ? [-8, 'الحاملين عم ينقصوا'] : null,
    boost ? [boost * 2, `على ترند عالمي «${m.trend.term}»`] : null,
    liq > 0 && h1 / liq >= 2 ? [6, 'التداول أضعاف السيولة: أي طلب بيرفعها'] : null,
    c1 > 80 ? [-12, `طلعت ${p0(c1)} بساعة: جزء من الانفجار راح`] : null,
    c24 > 500 ? [-8, `طلعت ${p0(c24)} بيوم`] : null,
    regime ? [clamp(regime.score * 0.08, -6, 6), regime.score > 0 ? 'السوق العام مساعد' : 'السوق العام ضدها'] : null,
  ]);
}

// --- the whole judgement of one meme coin -----------------------------------------------

// Every famous ticker belongs to a coin that is years or many months old. A
// young coin that carries one is almost always a copy for people who search by
// ticker, however clean the rest of it looks.
const COPY_MAX_AGE = 90 * 86_400_000;
const COPY_MAX_MCAP = 50e6;
function copycat(m, now) {
  const born = val(m.facts, 'createdAt');
  if (!FAMOUS_TICKERS.has(normKey(m.symbol)) || !(now - born < COPY_MAX_AGE) || val(m.facts, 'mcap') >= COPY_MAX_MCAP) return null;
  return { key: 'copycat', cap: 54, text: `الرمز «${m.symbol}» لعملة معروفة أقدم: غالباً نسخة`, need: 'قارن العنوان بعنوان العملة الأصلية' };
}

export function judgeMeme(m, { now = Date.now(), regime = null, weights = null, max = 85, confidence }) {
  const F = m.facts;
  const conf = confidence;
  const red = redLines(F, m.screen);
  const stage = m.plan?.stage || 'unknown';
  const lv = spotLevels(m.plan, m.priceUsd);
  const plan = m.plan ? { ...m.plan, levels1: lv } : null;
  const factors = memeFactors({ ...m, plan }, { now, regime });
  const lvl = m.screen?.level;
  const unknown = m.screen?.ar?.unknown_required || [];
  const warns = m.screen?.warnings?.length || 0;
  const zone = m.plan?.zone;
  const sc = STAGE_CAP[stage];
  const back = zone && stage === 'wait' ? `بتصير مناسبة إذا رجع السعر بين ${pxText(zone.lo)} و${pxText(zone.hi)} ورجع الشراء`
    : stage === 'zoneQuiet' ? 'بتصير مناسبة لما يرجع الحجم وهي بالمنطقة'
      : stage === 'chasing' ? 'استنى تصحيح 40-60% عن القمة'
        : stage === 'deep' ? 'بتصير مناسبة إذا رجع السعر لفوق المنطقة' : '';
  const cc = confidenceCap(conf.pct);
  const caps = [
    ...red.map((x) => ({ key: x.key, cap: x.cap, text: x.text })),
    sc ? { key: 'stage', cap: sc[0], text: sc[1], need: back } : null,
    lvl === 'incomplete' ? { key: 'screen', cap: unknown.length > 1 ? 50 : 54, text: `الفحص ناقص: ما عرفنا ${unknown.slice(0, 2).map(fieldName).join(' و')}`, need: 'كمّل الفحص من صفحة العملة، أو استنى السيرفر يقرأها من السلسلة' } : null,
    lvl === 'caution' && warns >= 3 ? { key: 'warns', cap: 54, text: `${warns} تحذيرات بالفحص الأمني`, need: 'في تحذيرات كتير لتكون صفقة نظيفة' } : null,
    copycat(m, now),
    cc < 100 ? { key: 'confidence', cap: cc, text: `الثقة بالبيانات ${conf.pct}% بس${conf.missing.length ? `: ناقص ${conf.missing.slice(0, 2).map((x) => x.ar).join(' و')}` : ''}`, need: 'استنى بيانات أكمل' } : null,
    regime?.level === 'off' && regime.score <= -50 ? { key: 'market', cap: 62, text: 'السوق العام نازل بقوة', need: '' } : null,
    staleCap(F.price?.at, now),
  ];
  const t = tally(factors, { weights, caps, max });
  return {
    ...t,
    confidence: conf,
    verdict: verdictOf({ score: t.score, confidence: conf, red, caps, need: back, ...sides(t.parts, sc ? 'entry' : '') }),
    red,
    risk: spotRisk({ red, confidence: conf, screen: lvl, F, now }),
    explosive: memeExplosive(m, { regime }),
    levels: lv,
  };
}

export const RISK_AR = { medium: 'متوسطة', high: 'عالية', extreme: 'عالية جداً', low: 'منخفضة' };

// A meme coin is never low risk. It is medium only when it is old enough,
// liquid enough and fully screened.
function spotRisk({ red, confidence, screen, F, now }) {
  const born = val(F, 'createdAt');
  const old = fin(born) && now - born > 3 * 86_400_000;
  let level = 'high';
  if (red.length || screen === 'avoid' || confidence.pct < 40) level = 'extreme';
  else if (screen === 'passed' && old && val(F, 'exitLiq') >= 50e3 && confidence.level === 'high') level = 'medium';
  return { level, ar: RISK_AR[level] };
}

export const confidenceText = (c) => (c ? `الثقة ${CONFIDENCE_AR[c.level]} (${c.pct}%)` : '');
export const sourceAr = (src) => SOURCES[src]?.ar || src || '';
