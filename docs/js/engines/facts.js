// Everything known about one Solana coin, merged from every source into one set
// of facts, each with its value, source, time and weight. Where two sources
// disagree the worse reading is used and the dispute is kept, so the score can
// say so. A field no source covers stays missing: it is never guessed.
// Pure: raw answers and the clock come in.
import { fromRugcheck, fromTrench } from './memeSafety.js';
import { fact, resolve, isKnown, confidenceOf } from './quality.js';

const DAY = 86_400_000;
const num = (x) => (x === null || x === undefined || x === '' ? NaN : Number(x));
const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const posOr = (x, fb) => (x > 0 ? x : fb);

// When a coin began, by the earliest source that says: a graduated coin's pool is
// younger than the coin. NaN when none does.
export function launchedAt({ pair, jup, gecko } = {}, now = Date.now()) {
  const at = [num(pair?.pairCreatedAt), Date.parse(jup?.firstPool?.createdAt || ''), Date.parse(gecko?.pool_created_at || '')].filter((x) => x > 0 && x <= now);
  return at.length ? Math.min(...at) : NaN;
}

// The liquidity lock from RugCheck: how much is locked or burned, and when the
// first large part of it opens. Tokens burned have no unlock date. The locker
// list is read loosely; a date that makes no sense counts as unknown.
export function lpLock(rug, now) {
  if (!rug || typeof rug !== 'object') return null;
  const markets = Array.isArray(rug.markets) ? rug.markets : [];
  const pct = fin(rug.lpLockedPct) ? rug.lpLockedPct : Math.max(-1, ...markets.map((m) => (fin(m?.lp?.lpLockedPct) ? m.lp.lpLockedPct : -1)));
  if (!(pct >= 0)) return null;
  const lockers = Object.values(rug.lockers && typeof rug.lockers === 'object' ? rug.lockers : {})
    .map((l) => {
      const raw = num(l?.unlockDate);
      const ms = raw > 1e12 ? raw : raw * 1000;
      return { usd: Math.max(0, num(l?.usdcLocked) || 0), until: ms > now - 30 * DAY && ms < now + 200 * 365 * DAY ? ms : null };
    })
    .filter((l) => l.until !== null)
    .sort((a, b) => a.until - b.until);
  let until = null;
  if (lockers.length) {
    const total = lockers.reduce((s, l) => s + l.usd, 0);
    let sum = 0;
    for (const l of lockers) {
      sum += l.usd;
      if (!(total > 0) || sum >= total * 0.25) { until = l.until; break; }
    }
  }
  return { pct, until, days: until === null ? null : (until - now) / DAY };
}

// Wallets RugCheck links through their transfers, as a share of the supply.
// Only a share worth a warning is reported: its absence proves nothing.
function linkedCluster(rug) {
  const supply = num(rug?.token?.supply);
  if (!(supply > 0) || !Array.isArray(rug?.insiderNetworks)) return NaN;
  const shares = rug.insiderNetworks.map((n) => (num(n?.tokenAmount ?? n?.totalAmount) / supply) * 100).filter((x) => x >= 1 && x <= 100);
  return shares.length ? Math.max(...shares) : NaN;
}

const share = (a, b) => (a >= 0 && b >= 0 && a + b > 0 ? a / (a + b) : NaN);

// Jupiter's window with enough trading in it to mean something: the last hour,
// else the last day.
function jupWindow(t) {
  for (const k of ['stats1h', 'stats6h', 'stats24h']) {
    const s = t?.[k];
    if (s && num(s.buyVolume) + num(s.sellVolume) >= 1000) return { s, k };
  }
  return null;
}

export function buildFacts({ pair = null, jup = null, rug = null, gecko = null, trench = null, mintAcc = null, onchain = null, past = null, health = null, now = Date.now() } = {}) {
  const curve = pair?.dexId === 'pumpfun';
  const dAt = pair?.fetchedAt ?? now;
  const jAt = jup?.fetchedAt ?? now;
  const gAt = gecko?.fetchedAt ?? now;
  const rAt = rug?.fetchedAt ?? now;
  const d = (v, shelf) => fact(v, 'dexscreener', dAt, shelf);
  const j = (v, shelf) => fact(v, 'jupiter', jAt, shelf);
  const g = (v, shelf) => fact(v, 'geckoterminal', gAt, shelf);
  const r = (v, shelf = 'slow') => fact(v, 'rugcheck', rAt, shelf);
  const o = { now, health };
  const pick = (list, opts = {}) => resolve(list, { ...o, ...opts });

  const rc = rug ? fromRugcheck(rug, pair).out : {};
  const tr = trench ? fromTrench(trench).out : {};
  const tAt = trench?.fetchedAt ?? now;
  const F = {};

  // --- price and size
  const price = num(pair?.priceUsd);
  F.price = pick([d(price), j(num(jup?.usdPrice))], { rel: 0.15 });
  F.mcap = pick([d(num(pair?.marketCap ?? pair?.fdv)), j(num(jup?.mcap))], { rel: 0.4 });

  // --- liquidity. What a seller can take out is the SOL or USDC side; when
  // most of the stated value is the coin itself, the pool is thinner than it looks.
  const liqUsd = num(pair?.liquidity?.usd);
  const quoteUsd = num(pair?.liquidity?.quote) * (price / num(pair?.priceNative));
  F.liq = curve ? null : pick([d(liqUsd), g(num(gecko?.reserve_in_usd))], { rel: 0.35, worse: 'low' });
  const quoteOk = quoteUsd > 0 && liqUsd > 0 && quoteUsd >= liqUsd * 0.005 && quoteUsd <= liqUsd * 1.05;
  F.exitLiq = curve ? null : quoteOk ? pick([d(quoteUsd)]) : F.liq ? { ...F.liq, v: F.liq.v / 2, assumed: true } : null;
  const own = past && past.liq > 0 && liqUsd > 0 ? (liqUsd / past.liq - 1) * 100 : NaN;
  F.liqChg = curve ? null : pick([j(num(jup?.stats1h?.liquidityChange)), d(own)], { abs: 12, worse: 'low' });

  // --- holders
  const jTop = num(jup?.audit?.topHoldersPercentage);
  F.top10 = pick(fin(rc.top10_pct) ? [r(rc.top10_pct)] : [j(jTop, 'slow')]);
  F.maxHolder = pick([r(rc.max_single_holder_pct)]);
  F.insiders = pick([r(rc.insiders_pct)]);
  F.cluster = pick([r(linkedCluster(rug))]);
  F.holders = pick([r(rc.holders), j(num(jup?.holderCount), 'slow')], { rel: 0.5, worse: 'low' });
  F.holderChg = pick([j(num(jup?.stats1h?.holderChange))]);
  F.holderChgDay = pick([j(num(jup?.stats24h?.holderChange))]);

  // --- authorities: the chain's own answer first
  const cAt = mintAcc?.fetchedAt ?? now;
  const auth = (k, jk) => {
    const c = mintAcc?.[k];
    const jv = jup?.audit?.[jk];
    return pick([
      ...(typeof c === 'boolean' ? [fact(c, 'chain', cAt, c ? 'fixed' : 'slow')] : []),
      ...(typeof rc[k === 'mintRevoked' ? 'mint_revoked' : 'freeze_revoked'] === 'boolean' ? [r(rc[k === 'mintRevoked' ? 'mint_revoked' : 'freeze_revoked'])] : []),
      ...(typeof jv === 'boolean' ? [j(jv, 'slow')] : []),
    ], { worse: 'low' });
  };
  F.mintRevoked = auth('mintRevoked', 'mintAuthorityDisabled');
  F.freezeRevoked = auth('freezeRevoked', 'freezeAuthorityDisabled');
  F.sellable = typeof rc.honeypot === 'boolean' ? pick([r(!rc.honeypot)]) : null;

  // --- liquidity lock
  const lock = lpLock(rug, now);
  F.lpPct = curve ? fact(100, 'dexscreener', dAt, 'live') : lock ? pick([r(lock.pct), ...(gecko?.locked_liquidity_percentage != null ? [g(num(gecko.locked_liquidity_percentage), 'slow')] : [])], { abs: 25 }) : null;
  F.lpDays = !curve && lock && lock.days !== null ? pick([r(lock.days)]) : null;

  // --- trading: how many wallets, not just how many trades
  const h1 = gecko?.transactions?.h1;
  const buyers = num(h1?.buyers);
  const sellers = num(h1?.sellers);
  F.buyers = pick([g(buyers)]);
  F.uniqueBuys = pick([g(num(h1?.buys) >= 10 ? buyers / num(h1.buys) : NaN)]);
  F.buyerShare = pick([g(buyers + sellers >= 10 ? share(buyers, sellers) : NaN)]);
  const jw = jupWindow(jup);
  const vol = jw ? num(jw.s.buyVolume) + num(jw.s.sellVolume) : NaN;
  const org = jw ? (num(jw.s.buyOrganicVolume) || 0) + (num(jw.s.sellOrganicVolume) || 0) : NaN;
  F.organic = pick([j(jw && (fin(jw.s.buyOrganicVolume) || fin(jw.s.sellOrganicVolume)) ? Math.min(1, org / vol) : NaN)]);
  F.organicLabel = jup?.organicScoreLabel ? j(String(jup.organicScoreLabel).toLowerCase()) : null;
  F.sus = typeof jup?.audit?.isSus === 'boolean' ? j(jup.audit.isSus, 'slow') : null;
  const tx = pair?.txns?.h1;
  F.txH1 = pick([d(num(tx?.buys) + num(tx?.sells))]);
  F.txBuyShare = pick([d(num(tx?.buys) + num(tx?.sells) >= 10 ? share(num(tx.buys), num(tx.sells)) : NaN)]);
  for (const w of ['m5', 'h1', 'h6', 'h24']) {
    F[`vol_${w}`] = pick([d(num(pair?.volume?.[w]))]);
    F[`chg_${w}`] = pick([d(num(pair?.priceChange?.[w]))]);
  }

  // --- the developer
  F.devPct = pick([r(rc.dev_pct), j(num(jup?.audit?.devBalancePercentage), 'slow')], { abs: 2, worse: 'high' });
  F.devLaunches = pick([fact(tr.dev_launch_count, 'trench', tAt, 'slow'), r(rc.dev_launch_count)], { abs: 2, worse: 'high' });
  F.devRugs = pick([fact(tr.dev_prev_rugs, 'trench', tAt, 'slow')]);
  F.devSold = typeof onchain?.devSold === 'boolean' ? fact(onchain.devSold, 'chain', onchain.at ?? now, onchain.devSold ? 'fixed' : 'slow') : null;

  // --- the first blocks. The chain's reading never changes, so it never ages.
  const oc = onchain && fin(onchain.bundled) ? fact(onchain.bundled, 'chain', onchain.at ?? now, 'fixed') : null;
  F.bundled = pick([...(oc ? [oc] : []), fact(tr.bundled_pct, 'trench', tAt, 'slow')], { abs: 5, worse: 'high' });
  F.bundleBought = onchain && fin(onchain.bundleBought) ? fact(onchain.bundleBought, 'chain', onchain.at ?? now, 'fixed') : null;
  F.snipers = onchain && fin(onchain.snipers) ? fact(onchain.snipers, 'chain', onchain.at ?? now, 'fixed') : null;

  // --- age
  const born = launchedAt({ pair, jup, gecko }, now);
  F.createdAt = born > 0 ? fact(born, pair?.pairCreatedAt ? 'dexscreener' : 'jupiter', now, 'fixed') : null;

  const out = { curve, at: now };
  for (const [k, f] of Object.entries(F)) if (isKnown(f)) out[k] = f;
  return out;
}

// What the owner checked by hand (Bubblemaps, a test sell) stands over any
// source, as it does in the safety screen, with the trust and the age of a
// reading made by hand.
const MANUAL = {
  bundled_pct: 'bundled', snipers_pct: 'snipers', cluster_max_pct: 'cluster', insiders_pct: 'insiders', dev_prev_rugs: 'devRugs', dev_launch_count: 'devLaunches',
  top10_pct: 'top10', max_single_holder_pct: 'maxHolder', dev_pct: 'devPct', mint_revoked: 'mintRevoked', freeze_revoked: 'freezeRevoked',
};
export function withManual(facts, manual, { now = Date.now(), at = now } = {}) {
  if (!facts || !manual || typeof manual !== 'object') return facts;
  const out = { ...facts };
  const put = (key, v) => {
    const f = resolve([fact(v, 'manual', at, 'slow')], { now });
    if (f) out[key] = f;
  };
  for (const [k, key] of Object.entries(MANUAL)) if (typeof manual[k] === 'boolean' || fin(manual[k])) put(key, manual[k]);
  if (typeof manual.honeypot === 'boolean') put('sellable', !manual.honeypot);
  if (typeof manual.can_sell_tested === 'boolean') put('sellable', manual.can_sell_tested);
  if (typeof manual.lp_burned_or_locked === 'boolean' && !facts.curve) put('lpPct', manual.lp_burned_or_locked ? 100 : 0);
  return out;
}

// What a decision on a meme coin needs to know, and how much each part counts.
export const MEME_FIELDS = [
  ['price', 'السعر', 6], ['txH1', 'عدد الصفقات', 5], ['exitLiq', 'السيولة الحقيقية', 10], ['top10', 'أعلى 10 حاملين', 12],
  ['maxHolder', 'أكبر محفظة', 6], ['mintRevoked', 'صلاحية السكّ', 8], ['freezeRevoked', 'صلاحية التجميد', 6], ['lpPct', 'قفل السيولة', 10],
  ['buyers', 'المشترون الفريدون', 7], ['organic', 'حصة التداول الحقيقي', 4], ['devPct', 'حصة المطوّر', 7], ['devLaunches', 'سجل المطوّر', 5],
  ['bundled', 'المحافظ المجمّعة (Bundles)', 12], ['createdAt', 'العمر', 4], ['holders', 'عدد الحاملين', 4],
];

export function memeConfidence(facts, { now, chart = false, regime = null } = {}) {
  const fields = MEME_FIELDS
    .filter(([k]) => !(facts?.curve && k === 'exitLiq'))
    .map(([key, ar, weight]) => ({ key, ar, weight, fact: facts?.[key] || null }));
  fields.push({ key: 'chart', ar: 'الشارت', weight: 10, fact: chart ? fact(1, 'geckoterminal', now) : null });
  fields.push({ key: 'regime', ar: 'حالة السوق', weight: 3, fact: regime ? fact(1, 'hyperliquid', regime.at, 'scan') : null });
  return confidenceOf(fields, { now });
}

export const val = (facts, key) => {
  const f = facts?.[key];
  return isKnown(f) ? f.v : undefined;
};
export const factOr = (facts, key, fb = NaN) => posOr(num(val(facts, key)), fb);

// The few readings of a coin the scans remember, to see liquidity and holders
// move between two of them. Bounded: the coins seen longest ago go first.
export function createMemory({ keep = 600, minGapMs = 4 * 60_000, maxAgeMs = 3 * 3600_000 } = {}) {
  const m = new Map();
  return {
    note(mint, now, { liq, holders, price } = {}) {
      const list = (m.get(mint) || []).filter((x) => now - x.at <= maxAgeMs);
      if (!list.length || now - list[list.length - 1].at >= minGapMs) list.push({ at: now, liq, holders, price });
      m.delete(mint);
      m.set(mint, list);
      while (m.size > keep) m.delete(m.keys().next().value);
    },
    // The oldest reading between `min` and `max` old.
    past(mint, now, { min = 10 * 60_000, max = 90 * 60_000 } = {}) {
      return (m.get(mint) || []).find((x) => now - x.at >= min && now - x.at <= max) || null;
    },
    size: () => m.size,
  };
}
