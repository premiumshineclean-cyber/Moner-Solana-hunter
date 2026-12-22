// Entry and exit plan for a meme coin, following the owner's meme-coin-hunter
// rules: never buy the green candle; enter on a 0.5-0.618 retracement of the
// last impulse (≈40-60% off the local high after big moves) with volume coming
// back; stop -15% to -30%, under the level that proves the setup wrong; first
// target at the last high; take the capital out at 2x; ladder the rest.
import { atr } from '../ta/indicators.js';

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
export const ROUND_LEVELS = [10e3, 50e3, 100e3, 300e3, 500e3, 1e6, 3e6, 5e6, 10e6, 50e6, 100e6, 500e6, 1e9];

export const STAGES = {
  avoid: 'تجنّبها — فشلت في الفحص الأمني',
  chasing: 'تطير الآن — لا تشتري الشمعة الخضراء، انتظر التصحيح',
  wait: 'فوق منطقة الدخول — انتظر رجوع السعر للمنطقة',
  zone: 'داخل منطقة الدخول والحجم يرجع',
  zoneQuiet: 'داخل منطقة الدخول لكن الحجم ضعيف — انتظر عودة الحجم',
  deep: 'تحت منطقة الدخول — مخاطرة أعلى، انتظر استعادة المنطقة',
  broken: 'كسرت قاع الموجة — الهيكل مكسور، ابتعد حتى تبني قاعدة جديدة',
  unknown: 'لا توجد شموع كافية — افتح الشارت وقرّر بنفسك',
};

// Impulse = lowest low before the highest high in the window.
export function impulse(candles) {
  if (!candles || candles.length < 20) return null;
  let hiIdx = 0;
  for (let i = 1; i < candles.length; i++) if (candles[i].h > candles[hiIdx].h) hiIdx = i;
  let lo = Infinity;
  for (let i = 0; i <= hiIdx; i++) lo = Math.min(lo, candles[i].l);
  const high = candles[hiIdx].h;
  if (!(lo > 0) || !(high > lo)) return null;
  return { high, low: lo, highTime: candles[hiIdx].t, hiIdx, movePct: (high / lo - 1) * 100 };
}

export function roundLevels(mcap) {
  if (!(mcap > 0)) return { support: null, resistance: null };
  let support = null;
  let resistance = null;
  for (const lv of ROUND_LEVELS) {
    if (lv <= mcap) support = lv;
    else { resistance = lv; break; }
  }
  return { support, resistance };
}

export function memePlan({ price, candles, pair = {}, screenLevel, settings = {} }) {
  const notes = [];
  const acct = settings.accountUsd ?? 1000;
  const budget = acct * ((settings.memeAllocPct ?? 15) / 100);
  const size = budget * ((settings.memePerTradePct ?? 10) / 100);
  const chgH1 = pair.priceChange?.h1;
  const mcap = pair.marketCap ?? pair.fdv;

  const win = candles && candles.length ? candles.slice(-288) : null;
  const imp = impulse(win);
  let zone = null;
  let stage = 'unknown';
  let volumeBack = null;
  let atrPct = null;
  if (imp && price > 0) {
    const range = imp.high - imp.low;
    zone = { lo: imp.high - 0.618 * range, hi: imp.high - 0.5 * range };
    const a = atr(win.map((k) => k.h), win.map((k) => k.l), win.map((k) => k.c), 14).at(-1);
    atrPct = Number.isFinite(a) ? (a / price) * 100 : null;
    const vols = win.map((k) => k.v);
    const recent = vols.slice(-6).reduce((s, v) => s + v, 0) / 6;
    const base = vols.slice(-30, -6).reduce((s, v) => s + v, 0) / Math.max(1, vols.slice(-30, -6).length);
    volumeBack = base > 0 ? recent / base >= 0.8 : null;
    const offHigh = (imp.high - price) / imp.high;
    if (price > zone.hi) stage = offHigh < 0.15 && (chgH1 ?? 0) > 20 ? 'chasing' : 'wait';
    else if (price >= zone.lo) stage = volumeBack === false ? 'zoneQuiet' : 'zone';
    else stage = price < imp.low ? 'broken' : 'deep';
  } else if ((chgH1 ?? 0) > 30) {
    stage = 'chasing';
  }
  if (screenLevel === 'avoid') stage = 'avoid';

  const entry = zone && price > zone.hi ? (zone.lo + zone.hi) / 2 : price;
  // The stop sits just under the 78.6% retracement, where the pullback has
  // failed, but never inside the coin's own noise (4 ATR) nor further than 30%.
  const noise = atrPct ? (atrPct * 4) / 100 : 0.2;
  const fail = imp && entry > 0 ? (imp.high - 0.786 * (imp.high - imp.low)) * 0.985 : NaN;
  const structural = fail > 0 && fail < entry ? 1 - fail / entry : 0;
  const slPct = clamp(Math.max(structural, noise), 0.15, 0.3);
  const targets = [];
  if (imp && entry > 0 && imp.high / entry >= 1.15 && imp.high / entry < 1.9) targets.push({ px: imp.high, x: imp.high / entry, text: 'القمة السابقة: أول مقاومة' });
  if (entry > 0) targets.push({ px: entry * 2, x: 2, text: 'عند 2x اسحب رأس مالك' }, { px: entry * 4, x: 4, text: 'عند 4x بيع ربع كمان' });
  const plan = {
    stage,
    stageText: STAGES[stage],
    impulse: imp,
    zone,
    offHighPct: imp ? ((imp.high - price) / imp.high) * 100 : null,
    entry,
    stop: entry * (1 - slPct),
    slPct: slPct * 100,
    stopWhy: structural >= 0.15 && structural <= 0.3 && structural >= noise ? 'تحت مستوى 78.6% من الموجة: إذا وصله، التصحيح صار انهيار' : 'خارج حركة السعر العادية، وبين 15% و30%',
    targets,
    at: win ? win[win.length - 1].t : null,
    ladder: [
      { x: 2, price: entry * 2, sellPct: 50, text: 'عند 2x اسحب رأس مالك (بيع 50%)' },
      { x: 4, price: entry * 4, sellPct: 25, text: 'عند +300% بيع ربع الكمية' },
      { x: 6, price: entry * 6, sellPct: 25, text: 'عند +500% بيع الباقي أو اتركه بوقف متحرك' },
    ],
    rules: [
      'حدّد الهدف ووقف الخسارة قبل الضغط على شراء.',
      'بعد سحب رأس المال انقل الوقف إلى سعر الدخول.',
      'اخرج 100% فوراً إذا باع المطوّر أو باعت المحافظ الكبيرة.',
      'لا تدخل بكل المبلغ: صفقات صغيرة وكثيرة أفضل من صفقة كبيرة.',
    ],
    sizing: {
      budget,
      size,
      maxLoss: size * slPct,
      text: `ميزانية الميم ${Math.round(settings.memeAllocPct ?? 15)}% من المحفظة، والصفقة ${Math.round(settings.memePerTradePct ?? 10)}% من ميزانية الميم.`,
    },
    atrPct,
    volumeBack,
    notes,
  };
  const lv = roundLevels(mcap);
  plan.levels = lv;
  if (lv.support) notes.push(`أقرب دعم دائري للقيمة السوقية ${fmtUsd(lv.support)}؛ كسره غالباً ينهار بقوة.`);
  if (lv.resistance) notes.push(`أقرب مقاومة دائرية ${fmtUsd(lv.resistance)}.`);
  if (pair.dexId === 'pumpfun' && mcap >= 50e3 && mcap <= 100e3) {
    notes.push('قريبة من التخرّج من pump.fun (69-100 ألف$): كثير من القنّاصين يبيعون عندها.');
  }
  if (pair.volume?.h24 && mcap && pair.volume.h24 > mcap * 3) notes.push('حجم التداول أضعاف القيمة السوقية: احتمال تداول وهمي أو بوتات.');
  return plan;
}

export function fmtUsd(x) {
  if (!Number.isFinite(x)) return '—';
  const a = Math.abs(x);
  if (a >= 1e9) return `${(x / 1e9).toFixed(2)}B$`;
  if (a >= 1e6) return `${(x / 1e6).toFixed(2)}M$`;
  if (a >= 1e3) return `${(x / 1e3).toFixed(1)}K$`;
  return `${x.toFixed(2)}$`;
}
