// The radar teaching itself. Every launch the server sees from its creation is
// described by a few plain features (links, developer share, serial launcher,
// copied name, early demand, time of day, world trend) and, 24 hours later,
// labelled by one fact the chain settles: did it graduate from pump.fun or not.
// Counts decay with a 7-day half-life, so the model follows the market.
//
// The model is counted, not fitted: for each feature value, how much more (or
// less) often launches with it graduated than launches overall, pulled toward
// the overall rate by a prior so small samples say little. It moves a launch's
// score by at most ±12 points, and only once enough launches are labelled.
import { devBuyPct, FAMOUS_TICKERS, normKey } from './radar.js';

export const LEARN = {
  minAgeMs: 90_000,
  maxAgeMs: 20 * 60_000,
  horizonMs: 24 * 3600_000,
  halfLifeMs: 7 * 24 * 3600_000,
  readyN: 3000,
  readyPos: 30,
  prior: 200,
  minPerValue: 150,
  liftCap: Math.log(3),
  pointsPerLn: 4,
  maxPoints: 12,
  keepPending: 30000,
};

export const FEATURE_AR = {
  links: 'عدد الروابط',
  tw: 'رابط تويتر',
  dev: 'حصة المطوّر',
  serial: 'إطلاقات المطوّر اليوم',
  clone: 'اسم مكرّر اليوم',
  famous: 'رمز عملة مشهورة',
  early: 'أول البلوكات',
  desc: 'طول الوصف',
  hour: 'ساعة الإطلاق (UTC)',
  trend: 'على ترند عالمي',
};

const VALUE_AR = {
  unknown: 'مش معروف', none: 'ما في', tweet: 'تغريدة مش حساب', profile: 'حساب', yes: 'نعم', no: 'لا',
  ok: 'هادية', busy: 'زحمة شراء', missing: 'ما انقرأت', failed: 'فشلت',
};

export const valueAr = (k, v) => (k === 'hour' ? `${v.slice(1)}-${Number(v.slice(1)) + 5}` : VALUE_AR[v] || v);

function bucket(x, edges, labels) {
  if (!Number.isFinite(x)) return 'unknown';
  for (let i = 0; i < edges.length; i++) if (x < edges[i]) return labels[i];
  return labels[labels.length - 1];
}

export function launchFeatures(l) {
  const m = l.meta;
  const metaKnown = l.metaStatus === 'ok';
  const tw = m?.twitter || '';
  const nLinks = [m?.twitter, m?.telegram, m?.website].filter(Boolean).length;
  const desc = typeof m?.description === 'string' ? m.description.trim().length : NaN;
  const hour = new Date(l.createdAt || 0).getUTCHours();
  return {
    links: metaKnown ? String(Math.min(nLinks, 3)) : 'unknown',
    tw: !metaKnown ? 'unknown' : !tw ? 'none' : /\/status\/\d+/.test(tw) ? 'tweet' : 'profile',
    dev: bucket(devBuyPct(l), [0.5, 5, 10, 20], ['<0.5', '0.5-5', '5-10', '10-20', '20+']),
    serial: l.creatorCount >= 3 ? '3+' : l.creatorCount === 2 ? '2' : '1',
    clone: l.cloneCount >= 1 ? 'yes' : 'no',
    famous: FAMOUS_TICKERS.has(normKey(l.symbol)) ? 'yes' : 'no',
    early: ['ok', 'busy', 'missing', 'failed'].includes(l.early) ? l.early : 'none',
    desc: metaKnown ? bucket(desc, [1, 61, 241], ['0', '1-60', '61-240', '240+']) : 'unknown',
    hour: `h${Math.floor(hour / 6) * 6}`,
    trend: l.trend?.term ? 'yes' : 'no',
  };
}

const emptyState = () => ({ v: 1, base: { n: 0, g: 0 }, feats: {}, pending: {}, decayedAt: 0, lifetime: { n: 0, g: 0 } });

export function createLearner(saved = null, opts = {}) {
  const C = { ...LEARN, ...opts };
  const st = saved && saved.v === 1 ? saved : emptyState();
  st.pending ||= {};
  st.feats ||= {};

  function decay(now) {
    if (!st.decayedAt) { st.decayedAt = now; return; }
    const f = 0.5 ** ((now - st.decayedAt) / C.halfLifeMs);
    if (!(f < 1)) return;
    st.base.n *= f;
    st.base.g *= f;
    for (const vals of Object.values(st.feats)) for (const c of Object.values(vals)) { c.n *= f; c.g *= f; }
    st.decayedAt = now;
  }

  function count(p) {
    st.base.n += 1;
    st.lifetime.n += 1;
    if (p.grad) { st.base.g += 1; st.lifetime.g += 1; }
    for (const [k, v] of Object.entries(p.f)) {
      const vals = (st.feats[k] ||= {});
      const c = (vals[v] ||= { n: 0, g: 0 });
      c.n += 1;
      if (p.grad) c.g += 1;
    }
  }

  const baseRate = () => (st.base.n > 0 ? st.base.g / st.base.n : 0);
  const ready = () => st.base.n >= C.readyN && st.base.g >= C.readyPos;

  function liftOf(k, v) {
    const c = st.feats[k]?.[v];
    const p0 = baseRate();
    if (!c || c.n < C.minPerValue || !(p0 > 0)) return null;
    const p = (c.g + C.prior * p0) / (c.n + C.prior);
    return { lift: p / p0, n: c.n };
  }

  return {
    // A launch counts only if the server saw it being created, and is read
    // between 90 s (links and early demand known) and 20 min after: later
    // arrivals are mostly coins that already did something, which would bias
    // every count toward success.
    register(l, now) {
      if (!l?.mint || l.seen !== 'created' || st.pending[l.mint]) return false;
      const age = now - (l.createdAt || now);
      if (age < C.minAgeMs || age > C.maxAgeMs) return false;
      st.pending[l.mint] = { at: l.createdAt, f: launchFeatures(l), grad: Boolean(l.migrated) };
      const keys = Object.keys(st.pending);
      if (keys.length > C.keepPending) {
        keys.sort((a, b) => st.pending[a].at - st.pending[b].at);
        for (const k of keys.slice(0, keys.length - C.keepPending)) delete st.pending[k];
      }
      return true;
    },
    graduate(mint) {
      const p = st.pending[mint];
      if (!p || p.grad) return false;
      p.grad = true;
      return true;
    },
    // Launches older than the horizon get their label and enter the counts.
    expire(now) {
      let n = 0;
      for (const [mint, p] of Object.entries(st.pending)) {
        if (now - p.at < C.horizonMs) continue;
        decay(now);
        count(p);
        delete st.pending[mint];
        n += 1;
      }
      return n;
    },
    ready,
    baseRate,
    adjust(features) {
      if (!ready()) return { delta: 0, ready: false };
      let sum = 0;
      let top = null;
      for (const [k, v] of Object.entries(features || {})) {
        const r = liftOf(k, v);
        if (!r) continue;
        const ln = Math.max(-C.liftCap, Math.min(C.liftCap, Math.log(r.lift)));
        sum += ln;
        if (!top || Math.abs(ln) > Math.abs(top.ln)) top = { k, v, ln };
      }
      const delta = Math.max(-C.maxPoints, Math.min(C.maxPoints, Math.round(sum * C.pointsPerLn)));
      if (!delta) return { delta: 0, ready: true };
      const mult = Math.exp(sum);
      const n = Math.round(st.lifetime.n).toLocaleString('en-US');
      const why = top ? ` (أقوى سبب: ${FEATURE_AR[top.k]} = ${valueAr(top.k, top.v)})` : '';
      const text = delta > 0
        ? `التعلّم الذاتي: من ${n} إطلاق راقبناها، اللي متلها تخرّجت ${mult.toFixed(1)}x أكتر من المعدّل${why}`
        : `التعلّم الذاتي: من ${n} إطلاق راقبناها، اللي متلها تخرّجت أقل من المعدّل (${mult.toFixed(2)}x)${why}`;
      return { delta, ready: true, mult, text };
    },
    summary() {
      const rows = [];
      for (const [k, vals] of Object.entries(st.feats)) {
        for (const v of Object.keys(vals)) {
          const r = liftOf(k, v);
          if (r) rows.push({ feature: k, value: v, label: `${FEATURE_AR[k] || k}: ${valueAr(k, v)}`, lift: r.lift, n: Math.round(r.n) });
        }
      }
      rows.sort((a, b) => b.lift - a.lift);
      return {
        ready: ready(),
        labelled: Math.round(st.lifetime.n),
        graduated: Math.round(st.lifetime.g),
        weighted: Math.round(st.base.n),
        baseRatePct: baseRate() * 100,
        pending: Object.keys(st.pending).length,
        needN: C.readyN,
        needPos: C.readyPos,
        best: rows.filter((r) => r.lift > 1).slice(0, 6),
        worst: rows.filter((r) => r.lift < 1).slice(-5).reverse(),
      };
    },
    toJSON: () => st,
  };
}
