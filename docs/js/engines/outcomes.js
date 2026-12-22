// What happened after each judgement. Every coin the hunter scores is watched
// for a day, bought or not: its price after 1, 4 and 24 hours, the highest and
// lowest it went, and which came first, +50% or -30%. From that:
//
//  1. calibration: how coins at each score, recommendation and explosive level
//     really did, so a score can be shown with its own record;
//  2. factor weights that move slowly toward what the results support.
//
// Guards against learning the wrong thing fast: a minimum of results with both
// outcomes, a prior that holds every weight at 1 until the data outweighs it, a
// step of at most 0.05 twice a day between 0.5 and 1.5, a check on the newest
// results the fit never saw, and a way back when the learned weights do worse
// than the original ones. Pure: prices and the clock come in.

const HOUR = 3600_000;

export const OUT = {
  horizons: [['h1', HOUR], ['h4', 4 * HOUR], ['h24', 24 * HOUR]],
  upPct: 50,
  downPct: 30,
  maxOpen: 300,
  keepDone: 1500,
  againMs: 12 * HOUR,   // the same coin is watched again after this long
  silentMs: 3 * HOUR,   // no price for this long at the end: judged on the last one
};

export const FIT = {
  minN: 60,             // finished results before any weight moves
  minEach: 12,          // of each outcome
  everyMs: 12 * HOUR,
  step: 0.05,
  lo: 0.5,
  hi: 1.5,
  prior: 4,             // how strongly each weight is held at 1
  clear: 2,             // margins of error a weight must stand clear of 1 to move
  holdout: 0.3,         // the newest share kept out of the fit
  worse: 0.01,          // AUC a new set may lose on the holdout before it is refused
  rollback: 0.05,       // AUC the current set may trail the original one by
  keepLog: 14,
};

export const BANDS = [[0, 40], [40, 55], [55, 70], [70, 101]];
export const bandOf = (score) => BANDS.findIndex(([a, b]) => score >= a && score < b);

// How coins judged like this one did: the rate for its score band, pulled
// toward the kind's overall rate so that a thin band does not boast.
export function bandOdds(mine, all, band) {
  if (!(mine?.n >= 25) || !(all?.n >= 50)) return null;
  const pull = (k) => (mine[k] * mine.n + all[k] * 20) / (mine.n + 20);
  return { n: mine.n, band, upPct: pull('upPct'), x2Pct: pull('x2Pct'), medHi: mine.medHi, medLo: mine.medLo };
}

// The same odds from the server's summary, for the phone.
export function oddsOf(summary, kind, score) {
  const b = bandOf(score);
  const k = summary?.kinds?.[kind];
  return k ? bandOdds(k.bands?.[b], k.all, BANDS[b]) : null;
}

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const r2 = (x) => Math.round(x * 100) / 100;
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
function median(xs) {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// --- watching a price ----------------------------------------------------------------

// Highest, lowest, the price at each horizon and which barrier fell first.
// Works on anything with { at, p0 }: a watched coin or a paper trade.
export function track(o, price, now) {
  if (!(price > 0) || !(o.p0 > 0)) return o;
  const pct = (price / o.p0 - 1) * 100;
  if (!fin(o.hi) || pct > o.hi) { o.hi = pct; o.hiAt = now; }
  if (!fin(o.lo) || pct < o.lo) { o.lo = pct; o.loAt = now; }
  if (!o.first) {
    if (pct >= OUT.upPct) o.first = 'up';
    else if (pct <= -OUT.downPct) o.first = 'down';
    if (o.first) o.firstAt = now;
  }
  o.marks ||= {};
  for (const [k, ms] of OUT.horizons) if (o.marks[k] === undefined && now - o.at >= ms) o.marks[k] = r2(pct);
  o.last = pct;
  o.lastAt = now;
  return o;
}

// --- the fit -------------------------------------------------------------------------

// The chance that a random winner scores above a random loser; 0.5 is a coin toss.
export function auc(scores, ys) {
  const idx = scores.map((s, i) => [s, ys[i]]).sort((a, b) => a[0] - b[0]);
  let pos = 0;
  let sum = 0;
  for (let i = 0; i < idx.length;) {
    let j = i;
    while (j < idx.length && idx[j][0] === idx[i][0]) j += 1;
    const rank = (i + j + 1) / 2; // average rank of the tie, from 1
    for (let k = i; k < j; k++) if (idx[k][1]) { pos += 1; sum += rank; }
    i = j;
  }
  const neg = idx.length - pos;
  return pos && neg ? (sum - (pos * (pos + 1)) / 2) / (pos * neg) : NaN;
}

const dot = (x, w, keys) => keys.reduce((s, k) => s + (x[k] || 0) * (w[k] ?? 1), 0);

// Solves A·x = b for a small symmetric matrix; also returns the diagonal of the
// inverse, which gives each unknown its margin of error.
function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i], ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
  for (let i = 0; i < n; i++) {
    let p = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(M[r][i]) > Math.abs(M[p][i])) p = r;
    if (Math.abs(M[p][i]) < 1e-12) return null;
    [M[i], M[p]] = [M[p], M[i]];
    const d = M[i][i];
    for (let c = i; c < M[i].length; c++) M[i][c] /= d;
    for (let r = 0; r < n; r++) {
      if (r === i || !M[r][i]) continue;
      const f = M[r][i];
      for (let c = i; c < M[r].length; c++) M[r][c] -= f * M[i][c];
    }
  }
  return { x: M.map((row) => row[n]), inv: M.map((row, i) => row[n + 1 + i]) };
}

// Logistic fit by Newton's method: rows of [1, features…], a pull toward
// `centre` of strength `hold` on each coefficient.
function logistic(rows, ys, centre, hold, iters = 12) {
  const k = centre.length;
  let th = centre.slice();
  let inv = null;
  for (let t = 0; t < iters; t++) {
    const g = th.map((v, i) => hold[i] * (v - centre[i]));
    const H = Array.from({ length: k }, (_, i) => Array.from({ length: k }, (_u, j) => (i === j ? hold[i] + 1e-9 : 0)));
    for (let r = 0; r < rows.length; r++) {
      const x = rows[r];
      let z = 0;
      for (let i = 0; i < k; i++) z += th[i] * x[i];
      const p = 1 / (1 + Math.exp(-clamp(z, -30, 30)));
      const e = p - (ys[r] ? 1 : 0);
      const v = Math.max(1e-6, p * (1 - p));
      for (let i = 0; i < k; i++) {
        g[i] += e * x[i];
        for (let j = 0; j <= i; j++) H[i][j] += v * x[i] * x[j];
      }
    }
    for (let i = 0; i < k; i++) for (let j = i + 1; j < k; j++) H[i][j] = H[j][i];
    const s = solve(H, g);
    if (!s) return null;
    inv = s.inv;
    const big = Math.max(...s.x.map(Math.abs));
    const damp = big > 2 ? 2 / big : 1;
    th = th.map((v, i) => v - s.x[i] * damp);
    if (big < 1e-6) break;
  }
  return { th, inv };
}

// Weights the results support. First how much the score as a whole says, then
// how much each factor deserves around that, held at 1 by the prior. A weight
// leaves 1 only by what stands clear of its own margin of error: chance alone
// moves nothing.
export function mapWeights(samples, keys, { prior = FIT.prior, clear = FIT.clear } = {}) {
  const ys = samples.map((s) => s.y);
  const pos = ys.filter(Boolean).length;
  const a0 = Math.log((pos + 1) / (samples.length - pos + 1));
  const ones = Object.fromEntries(keys.map((k) => [k, 1]));
  const one = logistic(samples.map((s) => [1, dot(s.x, ones, keys) / 10]), ys, [a0, 0.4], [0.01, 2]);
  const b = Math.max(0.15, one ? one.th[1] : 0.4);
  const fit = logistic(samples.map((s) => [1, ...keys.map((k) => (s.x[k] || 0) / 10)]), ys, [one ? one.th[0] : a0, ...keys.map(() => b)], [0.01, ...keys.map(() => prior / (b * b))]);
  if (!fit) return ones;
  return Object.fromEntries(keys.map((k, i) => {
    const d = fit.th[i + 1] / b - 1;
    const se = Math.sqrt(Math.max(0, fit.inv[i + 1])) / b;
    const t = Math.abs(d) / (se || 1);
    return [k, t > clear ? clamp(1 + d * (1 - (clear / t) ** 2), 0, 3) : 1];
  }));
}

// One careful move of the weights. Returns what was decided and why, in words.
export function learnWeights(samples, current = {}, opts = {}) {
  const C = { ...FIT, ...opts };
  const list = (samples || []).filter((s) => s && s.x && Number.isFinite(s.at)).sort((a, b) => a.at - b.at);
  const pos = list.filter((s) => s.y).length;
  const base = { n: list.length, pos };
  if (list.length < C.minN || pos < C.minEach || list.length - pos < C.minEach) {
    return { ...base, moved: false, weights: current, reason: 'wait', text: `بدّه ${C.minN} نتيجة على الأقل، منها ${C.minEach} ناجحة و${C.minEach} فاشلة` };
  }
  const keys = [...new Set(list.flatMap((s) => Object.keys(s.x)))].filter((k) => {
    const v = list.map((s) => s.x[k] || 0);
    const m = mean(v);
    return Math.sqrt(mean(v.map((x) => (x - m) ** 2))) > 0.3; // a factor that never varies teaches nothing
  });
  const cut = Math.max(1, Math.round(list.length * (1 - C.holdout)));
  const train = list.slice(0, cut);
  const test = list.slice(cut);
  const goal = mapWeights(train, keys, C);
  const next = { ...current };
  for (const k of keys) {
    const now = current[k] ?? 1;
    next[k] = r2(clamp(now + clamp(goal[k] - now, -C.step, C.step), C.lo, C.hi));
  }
  const ys = test.map((s) => s.y);
  const all = [...new Set([...keys, ...Object.keys(current)])];
  const score = (w) => auc(test.map((s) => dot(s.x, w, all)), ys);
  const was = score(current);
  const will = score(next);
  const orig = score({});
  const out = { ...base, goal, auc: { was: r2(was), will: r2(will), base: r2(orig) } };
  if (!fin(was) || !fin(will)) return { ...out, moved: false, weights: current, reason: 'one-sided', text: 'آخر النتائج كلها من نوع واحد: ما بتكفي للحكم' };
  if (was < orig - C.rollback) {
    const back = Object.fromEntries(Object.entries(current).map(([k, w]) => [k, r2(1 + (w - 1) / 2)]));
    return { ...out, moved: true, weights: back, reason: 'rollback', text: 'الأوزان المتعلّمة صارت أضعف من الأصلية على آخر النتائج: رجّعناها نص الطريق' };
  }
  if (will < was - C.worse) return { ...out, moved: false, weights: current, reason: 'refused', text: 'التعديل ما نفع على نتائج ما شافها: رفضناه' };
  const moved = keys.some((k) => (current[k] ?? 1) !== next[k]);
  return { ...out, moved, weights: next, reason: moved ? 'moved' : 'same', text: moved ? 'تعديل صغير قبلته آخر النتائج' : 'الأوزان مناسبة، ما في داعي للتعديل' };
}

// --- the book of outcomes ---------------------------------------------------------------

const emptyKind = () => ({ weights: {}, log: [], at: 0 });
// The weights a kind moved to, strongest move first, and why it has not moved.
export const movedWeights = (v) => Object.entries(v?.weights || {}).filter(([, w]) => Math.abs(w - 1) >= 0.02).sort((a, b) => Math.abs(b[1] - 1) - Math.abs(a[1] - 1));
export function waitAr(v) {
  if (!v?.wait) return '';
  if (v.wait.n < v.needN) return `الأوزان بتبلّش تتعدّل بعد ${v.needN} نتيجة كاملة (هلق ${v.wait.n})`;
  return `بدها ${v.needEach} ناجحة و${v.needEach} فاشلة ع الأقل لتقارن (هلق ${v.wait.pos} ناجحة من ${v.wait.n})`;
}

const emptyState = () => ({ v: 1, open: [], done: [], kinds: { meme: emptyKind(), launch: emptyKind(), perp: emptyKind() } });

export function createOutcomes(saved = null, opts = {}) {
  const C = { ...OUT, ...opts };
  const st = saved && saved.v === 1 ? { ...emptyState(), ...saved } : emptyState();
  st.kinds = { ...emptyState().kinds, ...(st.kinds || {}) };

  const group = (list) => {
    const got = list.filter((o) => fin(o.hi));
    const up = got.filter((o) => o.first === 'up').length;
    const m24 = got.map((o) => o.marks?.h24).filter(fin);
    return {
      n: got.length,
      up,
      upPct: got.length ? (up / got.length) * 100 : NaN,
      x2Pct: got.length ? (got.filter((o) => o.hi >= 100).length / got.length) * 100 : NaN,
      avgHi: mean(got.map((o) => o.hi)),
      avgLo: mean(got.map((o) => o.lo)),
      medHi: median(got.map((o) => o.hi)),
      medLo: median(got.map((o) => o.lo)),
      med24: median(m24),
      marks: Object.fromEntries(C.horizons.map(([k]) => {
        const v = got.map((o) => o.marks?.[k]).filter(fin);
        return [k, { n: v.length, win: v.length ? (v.filter((x) => x > 0).length / v.length) * 100 : NaN, med: median(v) }];
      })),
    };
  };

  const samplesOf = (kind) => st.done.filter((o) => o.kind === kind && fin(o.hi)).map((o) => ({ at: o.at, x: o.f, y: o.first === 'up' }));

  return {
    // A coin as it was judged. Watched once per 12 hours, from the price then.
    observe({ kind, mint, symbol = '', price, at, score, confidence = null, verdict = '', explosive = null, stage = '', factors = {} }) {
      if (!mint || !(price > 0) || !fin(score) || !st.kinds[kind]) return false;
      if (st.open.length >= C.maxOpen) return false;
      const seen = (o) => o.mint === mint && o.kind === kind && at - o.at < C.againMs;
      if (st.open.some((o) => o.mint === mint && o.kind === kind) || st.done.some(seen)) return false;
      st.open.push({
        kind, mint, sym: String(symbol).slice(0, 20), at, p0: price, s: Math.round(score), c: confidence, v: verdict, e: explosive, st: stage,
        f: Object.fromEntries(Object.entries(factors).filter(([, x]) => fin(x)).map(([k, x]) => [k, r2(x)])),
      });
      return true;
    },
    // The mints whose price is wanted now: young ones always, older ones when `all`.
    wanted(now, all = true) {
      return st.open.filter((o) => all || now - o.at <= HOUR).map((o) => o.mint);
    },
    step(prices, now) {
      const end = C.horizons[C.horizons.length - 1][1];
      const left = [];
      let closed = 0;
      for (const o of st.open) {
        track(o, prices.get(o.mint), now);
        const over = now - o.at >= end;
        const silent = now - (o.lastAt || o.at) >= C.silentMs;
        if (!over || (o.marks?.h24 === undefined && !silent)) { left.push(o); continue; }
        // No price at the end: what was last seen stands, and it is marked.
        if (o.marks?.h24 === undefined) { o.marks = { ...o.marks, h24: fin(o.last) ? r2(o.last) : undefined }; o.stale = true; }
        for (const k of ['last', 'lastAt', 'p0']) delete o[k];
        for (const k of ['hi', 'lo']) if (fin(o[k])) o[k] = r2(o[k]);
        st.done.push(o);
        closed += 1;
      }
      st.open = left;
      if (st.done.length > C.keepDone) st.done = st.done.slice(-C.keepDone);
      return closed;
    },
    // Tries one move for each kind when it is due. `extra` brings samples kept
    // elsewhere (the leverage trades' ledger).
    learn(now, extra = {}, fit = {}) {
      const F = { ...FIT, ...fit };
      const out = {};
      for (const [kind, k] of Object.entries(st.kinds)) {
        if (now - (k.at || 0) < F.everyMs) continue;
        const r = learnWeights(extra[kind] || samplesOf(kind), k.weights, F);
        k.at = now;
        k.weights = r.weights;
        out[kind] = r;
        if (r.reason === 'wait') { k.wait = { n: r.n, pos: r.pos }; continue; }
        delete k.wait;
        k.log.push({ at: now, n: r.n, pos: r.pos, reason: r.reason, text: r.text, auc: r.auc });
        if (k.log.length > F.keepLog) k.log = k.log.slice(-F.keepLog);
      }
      return out;
    },
    weights: () => Object.fromEntries(Object.entries(st.kinds).map(([kind, k]) => [kind, { ...k.weights }])),
    oddsFor(kind, score) {
      const all = st.done.filter((o) => o.kind === kind && fin(o.hi));
      return bandOdds(group(all.filter((o) => bandOf(o.s) === bandOf(score))), group(all), BANDS[bandOf(score)]);
    },
    summary() {
      const kinds = {};
      for (const kind of ['meme', 'launch']) {
        const list = st.done.filter((o) => o.kind === kind);
        kinds[kind] = {
          open: st.open.filter((o) => o.kind === kind).length,
          all: group(list),
          bands: BANDS.map(([a, b], i) => ({ from: a, to: Math.min(100, b), ...group(list.filter((o) => bandOf(o.s) === i)) })),
          verdicts: Object.fromEntries(['enter', 'wait', 'risky'].map((v) => [v, group(list.filter((o) => o.v === v))])),
          explosive: Object.fromEntries(['high', 'medium', 'low'].map((e) => [e, group(list.filter((o) => o.e === e))])),
        };
      }
      const learn = Object.fromEntries(Object.entries(st.kinds).map(([kind, k]) => [kind, {
        weights: k.weights, at: k.at || null, wait: k.wait || null, log: k.log.slice(-5).reverse(), needN: FIT.minN, needEach: FIT.minEach,
      }]));
      return { rule: { upPct: C.upPct, downPct: C.downPct, hours: 24 }, kinds, learn };
    },
    recent: (n = 20) => st.done.slice(-n).reverse(),
    toJSON: () => st,
  };
}
