// Data quality. Every number a decision rests on carries where it came from and
// when it was read. This file turns that into one honest figure: how much of
// what the decision needs is known, fresh and from a source worth trusting.
// Missing, old or contradicting data lowers the confidence, and low confidence
// puts a ceiling on the score. Pure: the clock and the health record come in.

const MIN = 60_000;
const HOUR = 3600_000;

// How far a source is from the fact itself. The chain and the exchange are the
// fact; an indexer reads it for us; a scanner judges it; a crowd repeats it.
// `health` is the name of the source in data/http.js's health record.
export const SOURCES = {
  chain: { ar: 'سلسلة سولانا', trust: 1, health: 'solana-rpc' },
  hyperliquid: { ar: 'Hyperliquid', trust: 1, health: 'hyperliquid' },
  radar: { ar: 'بث الرادار المباشر', trust: 0.95 },
  dexscreener: { ar: 'DexScreener', trust: 0.9, health: 'dexscreener' },
  geckoterminal: { ar: 'GeckoTerminal', trust: 0.9, health: 'geckoterminal' },
  jupiter: { ar: 'Jupiter', trust: 0.9, health: 'jupiter' },
  rugcheck: { ar: 'RugCheck', trust: 0.85, health: 'rugcheck' },
  coingecko: { ar: 'CoinGecko', trust: 0.9, health: 'coingecko' },
  fng: { ar: 'مؤشر الخوف والطمع', trust: 0.75, health: 'alternative.me' },
  manual: { ar: 'إدخالك', trust: 0.8 },
  trench: { ar: 'trench.bot', trust: 0.65, health: 'trench' },
};

// What each kind of fact is worth as it ages: `fresh` is full value, `dead` is
// none. A revoked authority or who bought in the first block never changes.
export const SHELF = {
  live: { fresh: 3 * MIN, dead: 30 * MIN },
  slow: { fresh: 20 * MIN, dead: 12 * HOUR },
  scan: { fresh: 10 * MIN, dead: 90 * MIN },
  fixed: { fresh: Infinity, dead: Infinity },
};

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

export function freshness(at, now, shelf = 'live') {
  const s = SHELF[shelf] || SHELF.live;
  if (!Number.isFinite(at)) return 0;
  if (s.dead === Infinity) return 1;
  const age = Math.max(0, now - at);
  if (age <= s.fresh) return 1;
  return clamp(1 - (age - s.fresh) / (s.dead - s.fresh), 0, 1);
}

// A source's record in this session, 0.3 to 1. A few failures early on say
// little, so the record starts from five imaginary successes.
export function reliability(h) {
  if (!h) return 1;
  const ok = Number(h.ok) || 0;
  const fail = Number(h.fail) || 0;
  return clamp((ok + 5) / (ok + fail + 5), 0.3, 1);
}

export function sourceTrust(src, health = null) {
  const s = SOURCES[src];
  const base = s ? s.trust : 0.5;
  return base * reliability(s?.health ? health?.[s.health] : null);
}

export const fact = (v, src, at, shelf = 'live') => ({ v, src, at, shelf });

const known = (f) => f && f.v !== null && f.v !== undefined && !(typeof f.v === 'number' && !Number.isFinite(f.v));
export const isKnown = known;

// One field, several sources. The most trusted fresh reading is used, unless
// another one disagrees by more than the tolerance: then the worse of the two
// is used and the field is marked as disputed. `worse` says which side is the
// risky one ('high' or 'low'); without it the trusted reading stands.
export function resolve(list, { now, health = null, abs = 0, rel = 0, worse = null } = {}) {
  const c = (list || []).filter(known).map((f) => ({ ...f, w: sourceTrust(f.src, health) * freshness(f.at, now, f.shelf) }));
  if (!c.length) return null;
  c.sort((a, b) => b.w - a.w);
  const top = c[0];
  const differs = (f) => {
    if (typeof f.v !== typeof top.v) return false;
    if (typeof top.v !== 'number') return f.v !== top.v;
    return Math.abs(f.v - top.v) > Math.max(abs, rel * Math.max(Math.abs(f.v), Math.abs(top.v)));
  };
  // A reading worth less than half the best one cannot dispute it.
  const against = c.slice(1).filter((f) => f.w >= top.w * 0.5 && differs(f));
  let used = top;
  if (against.length && worse) {
    const rank = (f) => (typeof f.v === 'number' ? f.v : f.v === true ? 1 : 0);
    for (const f of against) if (worse === 'high' ? rank(f) > rank(used) : rank(f) < rank(used)) used = f;
  }
  return {
    v: used.v,
    src: used.src,
    at: used.at,
    shelf: used.shelf,
    w: against.length ? used.w * 0.7 : used.w,
    n: c.length,
    conflict: against.length ? [used, ...c.filter((f) => f !== used)].slice(0, 3).map((f) => ({ src: f.src, v: f.v })) : null,
  };
}

export const CONFIDENCE = { high: 75, medium: 55 };
export const CONFIDENCE_AR = { high: 'عالية', medium: 'متوسطة', low: 'ضعيفة' };
export const confidenceLevel = (pct) => (pct >= CONFIDENCE.high ? 'high' : pct >= CONFIDENCE.medium ? 'medium' : 'low');

// `fields`: { key, ar, weight, fact }. The confidence is the share of the
// weight that is known, each field counted by its source's trust and its age.
export function confidenceOf(fields, { now }) {
  let have = 0;
  let need = 0;
  const missing = [];
  const stale = [];
  const conflicts = [];
  const srcs = new Map();
  for (const f of fields || []) {
    need += f.weight;
    if (!known(f.fact)) {
      missing.push({ key: f.key, ar: f.ar });
      continue;
    }
    const fr = freshness(f.fact.at, now, f.fact.shelf);
    have += f.weight * (Number.isFinite(f.fact.w) ? f.fact.w : sourceTrust(f.fact.src) * fr);
    if (fr < 0.5) stale.push({ key: f.key, ar: f.ar, at: f.fact.at });
    if (f.fact.conflict) conflicts.push({ key: f.key, ar: f.ar, values: f.fact.conflict });
    const s = srcs.get(f.fact.src) || { id: f.fact.src, ar: SOURCES[f.fact.src]?.ar || f.fact.src, at: 0, n: 0 };
    s.n += 1;
    s.at = Math.max(s.at, f.fact.at || 0);
    srcs.set(f.fact.src, s);
  }
  // Sources top out at 0.9 on most fields, so a full set of good data reads 100.
  const pct = need > 0 ? Math.round(clamp((have / need) * 110, 0, 100)) : 0;
  return { pct, level: confidenceLevel(pct), missing, stale, conflicts, sources: [...srcs.values()].sort((a, b) => b.n - a.n) };
}

// The ceiling low confidence puts on a score. A decision made half blind may
// not look like a strong one, however good the known half is.
export function confidenceCap(pct) {
  if (pct < 40) return 40;
  if (pct < CONFIDENCE.medium) return 54;
  if (pct < 65) return 72;
  return 100;
}

// Every source with its record, for the sources screen: working, struggling,
// down (its last answer was an error) or not asked yet.
export function sourceReport(health = {}, now = Date.now()) {
  return Object.entries(SOURCES).filter(([, s]) => s.health).map(([id, s]) => {
    const h = health[s.health];
    const rel = reliability(h);
    const down = Boolean(h && h.lastErrorAt && (!h.lastOk || h.lastErrorAt > h.lastOk));
    const state = !h ? 'idle' : down ? (h.ok ? 'shaky' : 'down') : rel < 0.75 ? 'shaky' : 'ok';
    return {
      id,
      ar: s.ar,
      trust: s.trust,
      reliability: rel,
      state,
      ok: h?.ok || 0,
      fail: h?.fail || 0,
      lastOk: h?.lastOk || null,
      ageMs: h?.lastOk ? now - h.lastOk : null,
      error: down ? h.lastError || '' : '',
    };
  });
}
