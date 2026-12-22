// Meme-coin scanner: discovery feeds → most liquid pair → momentum ranking →
// safety screen (RugCheck + DexScreener, the owner's rules) → facts merged from
// every source → plan → one judged score with a plain recommendation.
import { discoveryFeeds, pairsFor, rugReport, jupTokens, trench, ohlcv, poolStats, mintAccounts, isMint } from '../data/solana.js';
import { health } from '../data/http.js';
import { screenAr, buildScreenInput } from './memeSafety.js';
import { memePlan } from './memePlan.js';
import { buildFacts, memeConfidence, createMemory } from './facts.js';
import { judgeMeme } from './score.js';
import { trendOf } from './narratives.js';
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

// What earlier scans in this session read of each coin, to see its liquidity move.
const memory = createMemory();

// Runs `fn` over the list, a few at a time, keeping the order of nothing.
async function each(list, limit, fn) {
  const queue = list.slice();
  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, async () => {
    for (let x = queue.shift(); x !== undefined; x = queue.shift()) await fn(x);
  }));
}

// The safety screen of one coin. `onchain` holds what the chain itself said
// about its first blocks; `jup` and `mintAcc` stand in for RugCheck's fields
// when it does not answer.
export async function screenToken(row, { manual, useTrench = true, onchain = null, jup = row.jup || null, mintAcc = null } = {}) {
  let rug = null;
  let tr = null;
  const errors = [];
  try { rug = await rugReport(row.mint); } catch (e) { errors.push(`RugCheck: ${e.message}`); }
  // trench.bot reads a pump.fun launch's bundles, also after it graduates.
  if (useTrench && (row.dexId === 'pumpfun' || /pump$/.test(row.mint || ''))) {
    try { tr = await trench(row.mint); } catch { /* optional source */ }
  }
  const built = buildScreenInput({ rug, pair: row.pair, trench: tr, jup, mintAcc, onchain, manual });
  return { screen: screenAr(built.input), input: built.input, sources: built.sources, details: built.details, errors, raw: { rug, trench: tr } };
}

// Facts from everything read about a row. The raw reports stay out of the row:
// they are large, and the scan result is kept on the phone.
function factsOf(row, { rug, trench: tr, gecko = null, mintAcc = null, onchain = null, now }) {
  const past = memory.past(row.mint, now);
  const F = buildFacts({ pair: row.pair, jup: row.jup, rug, trench: tr, gecko, mintAcc, onchain, past, health, now });
  memory.note(row.mint, now, { liq: row.liq, holders: F.holders?.v, price: row.priceUsd });
  return F;
}

// The judged score of each row, from its facts, its plan, the market around it
// and any world trend its name rides. Cheap: run again whenever one changes.
// `weights` are the learned ones, by kind (engines/outcomes.js).
export function judgeRows(rows, { now = Date.now(), regime = null, hot = null, weights = null } = {}) {
  for (const r of rows || []) {
    if (!r?.facts) continue;
    if (hot) r.trend = trendOf(r, hot, now) || null;
    const confidence = memeConfidence(r.facts, { now, chart: Boolean(r.plan?.impulse), regime });
    r.judge = judgeMeme(r, { now, regime, weights: weights?.meme, confidence });
    r.rank = r.judge.score;
  }
  return rows;
}

const avoided = (r) => r.screen?.level === 'avoid';
export const sortRows = (rows) => rows.sort((a, b) => avoided(a) - avoided(b) || (b.rank ?? 0) - (a.rank ?? 0) || (b.score ?? 0) - (a.score ?? 0));

// `enrich(rows)` may resolve to a Map of mint → on-chain facts (bundles read
// from the chain, or by the server); `ctx` is what judgeRows takes.
export async function scanMemes({ settings = {}, manual = {}, onProgress = () => {}, enrich = null, ctx = {} } = {}) {
  const s = { ...MEME_DEFAULTS, ...settings };
  onProgress('اكتشاف العملات الجديدة والرائجة…');
  const { tokens: feed, failed } = await discoveryFeeds();
  const mints = feed.map((t) => t.mint).slice(0, 180);
  onProgress(`جلب بيانات ${count(mints.length, COINS)}…`);
  const pairs = await pairsFor(mints, { keepMs: 10 * 60_000 });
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
  // One call each for all of them: the mint accounts on the chain, the pools'
  // unique buyers, and what the caller knows of their first blocks.
  onProgress(`قراءة السلسلة والمشترين الفريدين لـ${count(top.length, COINS)}…`);
  const [accs, pools, chain] = await Promise.all([
    mintAccounts(top.map((r) => r.mint), settings.rpcUrl).catch(() => new Map()),
    poolStats(top.map((r) => r.pairAddress)).catch(() => new Map()),
    enrich ? Promise.resolve().then(() => enrich(top)).catch(() => new Map()) : new Map(),
  ]);
  let done = 0;
  await each(top, 3, async (r) => {
    const onchain = chain?.get?.(r.mint) || null;
    const mintAcc = accs.get(r.mint) || null;
    const { raw, ...screened } = await screenToken(r, { manual: manual[r.mint], useTrench: s.useTrench !== false, onchain, mintAcc });
    Object.assign(r, screened);
    r.plan = memePlan({ price: r.priceUsd, candles: null, pair: r.pair, screenLevel: r.screen.level, settings });
    r.facts = factsOf(r, { ...raw, gecko: pools.get(r.pairAddress) || null, mintAcc, onchain, now: Date.now() });
    done += 1;
    onProgress(`الفحص الأمني ${done}/${top.length}: ${r.symbol}`);
  });
  judgeRows(top, { ...ctx, now: Date.now() });
  sortRows(top);
  return { rows: top, others: rows.slice(s.screenTop), seen, kept: rows.length, failedFeeds: failed, at: Date.now() };
}

// The scan plans without candles, so none of its coins has an entry zone. The
// best ones get their 5-minute chart and a real plan: first those that passed
// or nearly passed the safety screen, then those it could not finish.
export async function chartRows(rows, settings = {}, { limit = 8, onChart = () => {} } = {}) {
  const order = { passed: 0, caution: 0, incomplete: 1 };
  const pick = (rows || [])
    .filter((r) => r.pairAddress && r.screen && r.screen.level in order)
    .sort((a, b) => order[a.screen.level] - order[b.screen.level] || (b.rank ?? 0) - (a.rank ?? 0))
    .slice(0, limit);
  let n = 0;
  for (const r of pick) {
    try {
      const candles = await ohlcv(r.pairAddress, { timeframe: 'minute', aggregate: 5, limit: 288 });
      r.plan = memePlan({ price: r.priceUsd, candles, pair: r.pair, screenLevel: r.screen.level, settings });
      delete r.candleError;
      n += 1;
      onChart(r, n, pick.length);
    } catch (e) { r.candleError = e.message; }
  }
  return n;
}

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

// Full analysis of one token (detail view, or a pasted contract address).
export async function analyzeToken(mint, { settings = {}, manual, onchain = null, ctx = {} } = {}) {
  if (!isMint(mint)) throw new Error('عنوان العقد غير صالح');
  const pairs = await pairsFor([mint.trim()]);
  const pair = pairs.get(mint.trim());
  if (!pair) throw new Error('ما لقيت زوج تداول لهذه العملة على سولانا');
  const row = toRow(pair);
  const [jup, accs, pools] = await Promise.all([
    jupTokens([row.mint], settings.jupiterKey).then((m) => m.get(row.mint) || null).catch(() => null),
    mintAccounts([row.mint], settings.rpcUrl).catch(() => new Map()),
    poolStats([row.pairAddress]).catch(() => new Map()),
  ]);
  row.jup = jup;
  Object.assign(row, scoreToken(row, jup));
  const mintAcc = accs.get(row.mint) || null;
  const [{ raw, ...screened }, candles] = await Promise.all([
    screenToken(row, { manual, useTrench: settings.useTrench !== false, onchain, mintAcc }),
    ohlcv(row.pairAddress, { timeframe: 'minute', aggregate: 5, limit: 288 }).catch((e) => { row.candleError = e.message; return null; }),
  ]);
  Object.assign(row, screened);
  row.candles = candles;
  row.plan = memePlan({ price: row.priceUsd, candles, pair, screenLevel: row.screen.level, settings });
  row.facts = factsOf(row, { ...raw, gecko: pools.get(row.pairAddress) || null, mintAcc, onchain, now: Date.now() });
  judgeRows([row], ctx);
  return row;
}
