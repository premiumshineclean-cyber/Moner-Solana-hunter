// Meme-coin scanner: discovery feeds → most liquid pair → momentum score →
// safety screen (RugCheck + DexScreener, the owner's rules) → plan.
import { discoveryFeeds, pairsFor, rugReport, jupTokens, trench, ohlcv, isMint } from '../data/solana.js';
import { screenAr, buildScreenInput } from './memeSafety.js';
import { memePlan } from './memePlan.js';
import { count, TRADES, COINS } from '../ui/format.js';

export const MEME_DEFAULTS = {
  minLiquidity: 10000,
  minMcap: 20000,
  maxMcap: 50e6,
  minVolH1: 3000,
  minAgeMin: 10,
  maxAgeDays: 30,
  screenTop: 10,
};

const n = (x) => (x === null || x === undefined || x === '' ? NaN : Number(x));

export function toRow(pair, feed = {}) {
  const created = n(pair.pairCreatedAt);
  return {
    mint: pair.baseToken?.address,
    symbol: String(pair.baseToken?.symbol ?? '?'),
    name: String(pair.baseToken?.name ?? ''),
    image: pair.info?.imageUrl || null,
    pairAddress: pair.pairAddress,
    dexId: pair.dexId,
    url: pair.url,
    priceUsd: n(pair.priceUsd),
    mcap: n(pair.marketCap ?? pair.fdv),
    liq: n(pair.liquidity?.usd),
    vol: { m5: n(pair.volume?.m5), h1: n(pair.volume?.h1), h6: n(pair.volume?.h6), h24: n(pair.volume?.h24) },
    chg: { m5: n(pair.priceChange?.m5), h1: n(pair.priceChange?.h1), h6: n(pair.priceChange?.h6), h24: n(pair.priceChange?.h24) },
    txH1: { buys: n(pair.txns?.h1?.buys), sells: n(pair.txns?.h1?.sells) },
    txH24: { buys: n(pair.txns?.h24?.buys), sells: n(pair.txns?.h24?.sells) },
    createdAt: Number.isFinite(created) ? created : null,
    ageMin: Number.isFinite(created) ? Math.max(0, (Date.now() - created) / 60000) : null,
    socials: (pair.info?.socials || []).filter((s) => typeof s?.url === 'string'),
    websites: (pair.info?.websites || []).filter((s) => typeof s?.url === 'string'),
    tags: feed.tags || [],
    boost: feed.boost || 0,
    pair,
  };
}

export function passesFilters(r, s = MEME_DEFAULTS) {
  const curve = r.dexId === 'pumpfun';
  if (!(r.mcap >= s.minMcap) || r.mcap > s.maxMcap) return false;
  if (!curve && !(r.liq >= s.minLiquidity)) return false;
  if (!(r.vol.h1 >= s.minVolH1)) return false;
  if (r.ageMin !== null && (r.ageMin < s.minAgeMin || r.ageMin > s.maxAgeDays * 1440)) return false;
  return true;
}

// Momentum and quality, 0-100, with the reasons shown to the user.
export function scoreToken(r, jup) {
  const f = [];
  const add = (d, text) => { if (d) f.push({ d, text }); };
  const buys = r.txH1.buys || 0;
  const sells = r.txH1.sells || 0;
  const tx = buys + sells;
  const buyShare = tx ? buys / tx : 0.5;
  add(tx >= 300 ? 12 : tx >= 100 ? 7 : tx < 30 ? -10 : 0, `${count(tx, TRADES)} في الساعة الأخيرة`);
  add(buyShare >= 0.6 ? 10 : buyShare >= 0.53 ? 5 : buyShare < 0.42 ? -10 : 0, `المشترون ${Math.round(buyShare * 100)}% من الصفقات`);
  const turnover = r.mcap > 0 ? r.vol.h1 / r.mcap : 0;
  add(turnover >= 0.25 ? 10 : turnover >= 0.08 ? 6 : turnover < 0.02 ? -6 : 0, `حجم الساعة ${Math.round(turnover * 100)}% من القيمة السوقية`);
  const h1 = r.chg.h1;
  if (Number.isFinite(h1)) {
    if (h1 > 80) add(-8, `صعدت ${Math.round(h1)}% خلال ساعة: لا تطارد القمة`);
    else if (h1 >= 5) add(8, `زخم صاعد +${Math.round(h1)}% خلال ساعة`);
    else if (h1 < -25) add(-8, `هبطت ${Math.round(h1)}% خلال ساعة`);
  }
  if (Number.isFinite(r.chg.h6) && r.chg.h6 > 0 && Number.isFinite(r.chg.h24) && r.chg.h24 > 0) add(5, 'الاتجاه صاعد على 6 و24 ساعة');
  if (r.dexId !== 'pumpfun') add(r.liq >= 100000 ? 10 : r.liq >= 40000 ? 5 : r.liq < 15000 ? -6 : 0, `السيولة ${Math.round(r.liq / 1000)} ألف$`);
  if (r.ageMin !== null) add(r.ageMin < 30 ? -8 : r.ageMin <= 3 * 1440 ? 4 : 0, r.ageMin < 30 ? 'عمرها أقل من 30 دقيقة: منطقة القنّاصين' : 'عمر مناسب للمتابعة');
  add(r.socials.length || r.websites.length ? 5 : -6, r.socials.length || r.websites.length ? 'لها حسابات تواصل' : 'بدون حسابات تواصل');
  if (r.tags.includes('trending')) add(4, 'ضمن الرائج على GeckoTerminal');
  if (r.tags.includes('cto')) add(2, 'استحواذ مجتمعي (CTO)');
  if (r.vol.h24 > 3 * r.mcap) add(-6, 'حجم 24 ساعة أضعاف القيمة السوقية: احتمال تداول وهمي');
  if (jup) {
    const label = String(jup.organicScoreLabel || '').toLowerCase();
    add(label === 'high' ? 8 : label === 'low' ? -8 : 0, `جودة التداول عند Jupiter: ${label || 'غير معروفة'}`);
    if (jup.audit?.isSus) add(-15, 'Jupiter يصنّفها مشبوهة');
  }
  const score = Math.max(0, Math.min(100, Math.round(50 + f.reduce((s, x) => s + x.d, 0))));
  return { score, factors: f };
}

const SAFETY_WEIGHT = { passed: 1, caution: 0.9, incomplete: 0.8, avoid: 0 };

export async function screenToken(row, { manual, useTrench = true } = {}) {
  let rug = null;
  let tr = null;
  const errors = [];
  try { rug = await rugReport(row.mint); } catch (e) { errors.push(`RugCheck: ${e.message}`); }
  // trench.bot reads a pump.fun launch's bundles, also after it graduates.
  if (useTrench && (row.dexId === 'pumpfun' || /pump$/.test(row.mint || ''))) {
    try { tr = await trench(row.mint); } catch { /* optional source */ }
  }
  const built = buildScreenInput({ rug, pair: row.pair, trench: tr, manual });
  return { screen: screenAr(built.input), input: built.input, sources: built.sources, details: built.details, errors };
}

export async function scanMemes({ settings = {}, manual = {}, onProgress = () => {} } = {}) {
  const s = { ...MEME_DEFAULTS, ...settings };
  onProgress('اكتشاف العملات الجديدة والرائجة…');
  const { tokens: feed, failed } = await discoveryFeeds();
  const mints = feed.map((t) => t.mint).slice(0, 180);
  onProgress(`جلب بيانات ${count(mints.length, COINS)}…`);
  const pairs = await pairsFor(mints);
  const feedBy = new Map(feed.map((t) => [t.mint, t]));
  let rows = [...pairs.values()].map((p) => toRow(p, feedBy.get(p.baseToken?.address)));
  const seen = rows.length;
  rows = rows.filter((r) => passesFilters(r, s));
  let jup = new Map();
  try { jup = await jupTokens(rows.slice(0, 100).map((r) => r.mint), settings.jupiterKey); } catch { /* optional */ }
  for (const r of rows) {
    r.jup = jup.get(r.mint) || null;
    Object.assign(r, scoreToken(r, r.jup));
  }
  rows.sort((a, b) => b.score - a.score);
  const top = rows.slice(0, s.screenTop);
  for (let i = 0; i < top.length; i++) {
    onProgress(`الفحص الأمني ${i + 1}/${top.length}: ${top[i].symbol}`);
    Object.assign(top[i], await screenToken(top[i], { manual: manual[top[i].mint] }));
    top[i].rank = Math.round(top[i].score * (SAFETY_WEIGHT[top[i].screen.level] ?? 0.5));
    top[i].plan = memePlan({ price: top[i].priceUsd, candles: null, pair: top[i].pair, screenLevel: top[i].screen.level, settings });
  }
  top.sort((a, b) => b.rank - a.rank);
  return { rows: top, others: rows.slice(s.screenTop), seen, kept: rows.length, failedFeeds: failed, at: Date.now() };
}

// Full analysis of one token (detail view, or a pasted contract address).
// Bundle and sniper shares read from the chain fill fields the other sources
// left empty and replace an earlier on-chain reading; they never replace another
// source. The user's own entries are applied after this and still win.
export function applyOnchain(input, sources, onchain = {}) {
  const inp = { ...input };
  const src = { ...sources };
  for (const [k, val] of Object.entries(onchain || {})) {
    if (Number.isFinite(val) && (!(k in inp) || src[k] === 'onchain')) {
      inp[k] = val;
      src[k] = 'onchain';
    }
  }
  return { input: inp, sources: src };
}

export async function analyzeToken(mint, { settings = {}, manual } = {}) {
  if (!isMint(mint)) throw new Error('عنوان العقد غير صالح');
  const pairs = await pairsFor([mint.trim()]);
  const pair = pairs.get(mint.trim());
  if (!pair) throw new Error('ما لقيت زوج تداول لهذه العملة على سولانا');
  const row = toRow(pair);
  let jup = null;
  try { jup = (await jupTokens([row.mint], settings.jupiterKey)).get(row.mint) || null; } catch { /* optional */ }
  row.jup = jup;
  Object.assign(row, scoreToken(row, jup));
  Object.assign(row, await screenToken(row, { manual }));
  let candles = null;
  try { candles = await ohlcv(row.pairAddress, { timeframe: 'minute', aggregate: 5, limit: 288 }); } catch (e) { row.candleError = e.message; }
  row.candles = candles;
  row.plan = memePlan({ price: row.priceUsd, candles, pair, screenLevel: row.screen.level, settings });
  return row;
}
