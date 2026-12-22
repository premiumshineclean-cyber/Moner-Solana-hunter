// The one button: every trade the scans found, scored on one 0-100 scale from
// named parts, so the screen can say which is best and why, and what the next
// one lacks. Leverage trades rest on a backtest of their own market and on the
// server's paper results; a launch or a meme has no such record, so their
// scores are capped lower. Each pick also says plainly whether it suits an entry
// now, how sure the data behind it is, how explosive it is and what holds it
// back. Nothing here is a promise: a score orders what the rules and the data
// say today.
import { checklist } from './radar.js';
import { crowdFit } from './context.js';
import { leverageTable } from './leverage.js';
import { judgeLaunch, judgePerp, tracePart } from './judge.js';
import { regimeSpotPts, regimePerpPts } from './regime.js';
import { ENTER_MIN } from './score.js';
import { count } from '../ui/format.js';

export const PICK_CAP = { perp: 100, launch: 80, meme: 85 };
// Below this the best pick is only the least weak: shown as such, never as a trade to take.
export const PICK_STRONG = ENTER_MIN;
export const LAUNCH_PICK_MS = 30 * 60_000;
const EARLY = new Set(['fresh', 'early', 'running']);
// Where the price sits against the entry zone matters as much as safety: a
// meme without a chart has no zone, and one flying has no entry yet.
const MEME_STAGE = { zone: 20, zoneQuiet: 12, wait: 2, deep: 0, chasing: -8, unknown: -5 };
const MEME_SKIP = new Set(['broken', 'avoid']);

const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const r1 = (x) => Math.round(x * 10) / 10;
const sumParts = (parts) => parts.reduce((s, p) => s + p.pts, 0);
const fmtR = (x) => `${x >= 0 ? '+' : ''}${x.toFixed(2)}R`;

function finish(kind, parts, extra) {
  const score = Math.round(clamp(sumParts(parts), 0, PICK_CAP[kind]));
  return { kind, score, parts: parts.filter((p) => p.pts !== 0).map((p) => ({ ...p, pts: r1(p.pts) })), ...extra };
}

// A judged trade as a pick: its score after the ceilings, and everything the
// judgement says about it.
const judged = (kind, j, extra) => ({
  kind,
  score: j.score,
  parts: j.parts.filter((p) => p.pts !== 0 || p.label),
  raw: j.raw,
  points: j.points,
  verdict: j.verdict,
  confidence: j.confidence,
  limits: j.limits,
  risk: j.risk,
  explosive: j.explosive,
  levels: j.levels,
  ...extra,
});

export function perpPick(r, { paperByStrategy = {}, settings = {}, now = Date.now(), scanAt = null, regime = null, weights = null } = {}) {
  const sig = r?.signal;
  const plan = r?.plan;
  if (!sig || sig.status !== 'valid' || !plan || (r.quality !== 'strong' && r.quality !== 'medium')) return null;
  const ev = r.evals?.[sig.strategy] || {};
  const parts = [];
  parts.push({ key: 'quality', label: r.quality === 'strong' ? 'الاستراتيجية قوية بالباكتست' : 'الاستراتيجية متوسطة بالباكتست', pts: r.quality === 'strong' ? 40 : 28 });
  const oos = ev.oos;
  if (oos && oos.n >= 5 && Number.isFinite(oos.expectancyR)) {
    parts.push({ key: 'oos', label: `آخر فترة (خارج التدريب): ${fmtR(oos.expectancyR)} لكل صفقة على ${oos.n} صفقة`, pts: clamp(oos.expectancyR * 40, -10, 20) });
  }
  if (ev.all?.n > 0) parts.push({ key: 'sample', label: `${ev.all.n} صفقة بالسجل`, pts: clamp((Math.log2(ev.all.n) / 7) * 8, 0, 8) });
  if (Number.isFinite(plan.rrNet)) parts.push({ key: 'rr', label: `العائد للمخاطرة بعد الرسوم ${plan.rrNet.toFixed(1)}`, pts: clamp((plan.rrNet - 1) * 5, 0, 10) });
  const dir = sig.side === 'long' ? 1 : -1;
  const hi = r.trend?.high;
  if (hi === dir) parts.push({ key: 'trend', label: 'مع اتجاه الإطار الأكبر', pts: 5 });
  else if (hi === -dir) parts.push({ key: 'trend', label: 'عكس اتجاه الإطار الأكبر', pts: -5 });
  const fit = crowdFit(sig.side, r.crowd);
  if (fit === 'against') parts.push({ key: 'crowd', label: 'عكس الزحمة: بتقبض التمويل', pts: 4 });
  else if (fit === 'with') parts.push({ key: 'crowd', label: 'مع الزحمة: بتدفع تمويل والخروج ممكن يزدحم', pts: -4 });
  if (r.cluster?.pick && r.cluster.pick !== r.coin) parts.push({ key: 'cluster', label: `نفس رهان ${r.cluster.pick} (حركتهم متشابهة)`, pts: -10 });
  if (sig.moveR > 0) parts.push({ key: 'late', label: `السعر مشي ${sig.moveR.toFixed(2)}R من الإشارة`, pts: -clamp(sig.moveR * 6, 0, 6) });
  const paper = paperByStrategy[sig.strategy];
  if (paper?.n >= 10 && Number.isFinite(paper.expectancyR)) {
    parts.push({ key: 'paper', label: `نتيجة الصفقات الوهمية على السيرفر: ${fmtR(paper.expectancyR)} على ${paper.n} صفقة`, pts: clamp(paper.expectancyR * 20, -8, 8) });
  }
  const mk = regimePerpPts(regime, sig.side, r.coin);
  if (mk) parts.push({ key: 'market', label: mk > 0 ? `${regime.ar} لهالجهة` : `عكس السوق العام: ${regime.parts[0]?.text || ''}`, pts: mk });
  const lev = leverageTable({
    entry: plan.entry,
    stop: plan.stop,
    target: plan.target,
    side: sig.side,
    fundingHourly: r.market?.funding,
    maxLeverage: plan.maxLeverage,
    accountUsd: settings.accountUsd ?? 1000,
    riskPct: settings.riskPct ?? 1,
    feePct: settings.feePct ?? 0.095,
  });
  const j = judgePerp(r, parts, { ev, plan, lev, now, scanAt, regime, weights: weights?.perp, max: PICK_CAP.perp });
  return judged('perp', j, {
    id: `perp:${r.coin}`,
    title: r.coin,
    side: sig.side,
    strategy: sig.strategy,
    quality: r.quality,
    plan,
    lev,
    evidence: { all: ev.all || null, oos: oos || null },
    href: `#/perp/${encodeURIComponent(r.coin)}`,
  });
}

export function launchPick(l, now, { regime = null, weights = null } = {}) {
  if (!l || l.migrated || l.verdict === 'danger' || !EARLY.has(l.stage)) return null;
  if (l.verdict !== 'promising' && l.verdict !== 'watch') return null;
  const age = now - (l.createdAt || now);
  if (!(age < LAUNCH_PICK_MS)) return null;
  const parts = [{ key: 'radar', label: `تقييم الرادار ${l.score}/100`, pts: (l.score || 0) * 0.6 }];
  const items = checklist(l);
  const known = items.filter((c) => c.ok !== null);
  const failed = items.filter((c) => c.ok === false);
  if (failed.length) parts.push({ key: 'check', label: `فشلت في ${failed.length} من بنود الفحص`, pts: -10 });
  else if (known.length === items.length) parts.push({ key: 'check', label: 'اجتازت كل بنود الفحص', pts: 15 });
  else if (known.length >= 6) parts.push({ key: 'check', label: `اجتازت ${known.length} من ${items.length} بنود (الباقي مش معروف)`, pts: 5 });
  if (age < 5 * 60_000) parts.push({ key: 'fresh', label: 'عمرها أقل من 5 دقايق', pts: 5 });
  else if (age < 15 * 60_000) parts.push({ key: 'fresh', label: 'عمرها أقل من ربع ساعة', pts: 3 });
  const warns = (l.flags || []).filter((x) => x.level === 'warn').length;
  if (warns) parts.push({ key: 'warn', label: `${count(warns, ['تحذير واحد', 'تحذيرين', 'تحذيرات', 'تحذير'])} من الرادار`, pts: -Math.min(12, warns * 4) });
  const { part, shape } = tracePart(l);
  if (shape.stage !== 'unknown') parts.push(part);
  if (regime) parts.push({ key: 'market', label: `${regime.ar}: ${regime.parts[0]?.text || ''}`, pts: regimeSpotPts(regime) });
  const j = judgeLaunch(l, parts, { now, regime, weights: weights?.launch, max: PICK_CAP.launch, shape });
  return judged('launch', j, {
    stage: j.stage,
    id: `launch:${l.mint}`,
    title: l.symbol || l.name || l.mint.slice(0, 6),
    mint: l.mint,
    trend: l.trend || null,
    learned: l.learned?.delta ? l.learned : null,
    href: `#/launch/${l.mint}`,
  });
}

// A meme judged from its facts (engines/score.js). A row without facts, from a
// scan cached by an earlier version, keeps the older sum of parts.
export function memePick(m) {
  const lvl = m?.screen?.level;
  if (!m || !lvl || lvl === 'avoid' || MEME_SKIP.has(m.plan?.stage)) return null;
  if (m.judge) {
    if (m.judge.red.length) return null;
    return judged('meme', m.judge, {
      id: `meme:${m.mint}`,
      title: m.symbol,
      mint: m.mint,
      plan: m.plan || null,
      stage: m.plan?.stage || 'unknown',
      trend: m.trend || null,
      href: `#/meme/${encodeURIComponent(m.mint)}`,
    });
  }
  const parts = [];
  parts.push({ key: 'safety', label: lvl === 'passed' ? 'اجتازت الفحص الأمني' : lvl === 'caution' ? 'الفحص الأمني نبّه' : 'الفحص الأمني ناقص', pts: lvl === 'passed' ? 25 : lvl === 'caution' ? 12 : 5 });
  if (Number.isFinite(m.score)) parts.push({ key: 'momentum', label: `زخم وجودة التداول ${m.score}/100`, pts: m.score * 0.2 });
  const st = m.plan?.stage || 'unknown';
  if (st in MEME_STAGE) parts.push({ key: 'stage', label: m.plan?.stageText || 'ما في شارت: منطقة الدخول مش معروفة', pts: MEME_STAGE[st] });
  if (m.liq >= 100_000) parts.push({ key: 'liq', label: `سيولة ${Math.round(m.liq / 1000)} ألف$`, pts: 5 });
  else if (m.liq >= 40_000) parts.push({ key: 'liq', label: `سيولة ${Math.round(m.liq / 1000)} ألف$`, pts: 3 });
  if (m.socials?.length || m.websites?.length) parts.push({ key: 'social', label: 'لها حسابات تواصل', pts: 3 });
  const tx = (m.txH24?.buys || 0) + (m.txH24?.sells || 0);
  if (tx >= 5000) parts.push({ key: 'community', label: `${tx.toLocaleString('en-US')} صفقة باليوم: اهتمام واسع`, pts: 5 });
  else if (tx >= 1500) parts.push({ key: 'community', label: `${tx.toLocaleString('en-US')} صفقة باليوم`, pts: 3 });
  const days = m.ageMin / 1440;
  if (days >= 1 && days <= 14) parts.push({ key: 'age', label: `عمرها ${Math.round(days)} يوم: نجت من أول يوم`, pts: 5 });
  return finish('meme', parts, {
    id: `meme:${m.mint}`,
    title: m.symbol,
    mint: m.mint,
    plan: m.plan || null,
    href: `#/meme/${encodeURIComponent(m.mint)}`,
  });
}

export function buildPicks({ perps = [], launches = [], memes = [], now = Date.now(), paperByStrategy = {}, settings = {}, regime = null, weights = null, perpsAt = null } = {}) {
  const picks = [
    ...perps.map((r) => perpPick(r, { paperByStrategy, settings, now, scanAt: perpsAt, regime, weights })),
    ...launches.map((l) => launchPick(l, now, { regime, weights })),
    ...memes.map((m) => memePick(m)),
  ].filter(Boolean);
  picks.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return { picks, best: picks[0] || null, counts: { perps: perps.length, launches: launches.length, memes: memes.length } };
}

const KIND_AR = { perp: 'صفقة رافعة', launch: 'إطلاق جديد', meme: 'ميم كوين' };

// Why `a` ranks above `b`, in a few short lines.
export function comparePicks(a, b) {
  if (!a || !b) return [];
  const out = [];
  if (a.kind === b.kind) {
    const pb = new Map(b.parts.map((p) => [p.key, p]));
    const pa = new Map(a.parts.map((p) => [p.key, p]));
    const keys = new Set([...pa.keys(), ...pb.keys()]);
    const diffs = [...keys]
      .map((k) => ({ k, d: (pa.get(k)?.pts || 0) - (pb.get(k)?.pts || 0), a: pa.get(k), b: pb.get(k) }))
      .filter((x) => x.d > 0.5)
      .sort((x, y) => y.d - x.d)
      .slice(0, 3);
    for (const x of diffs) {
      if (x.a && x.b) out.push(`${x.a.label}، أما ${b.title}: ${x.b.label}`);
      else if (x.a) out.push(x.a.label);
      else out.push(`${b.title}: ${x.b.label}`);
    }
  } else {
    out.push(`${a.title} ${KIND_AR[a.kind]} و${b.title} ${KIND_AR[b.kind]}`);
    if (a.kind === 'perp') out.push('صفقة الرافعة إلها سجل مجرّب على نفس السوق، والميم أو الإطلاق ما إلهم سجل');
    const top = a.parts.filter((p) => p.pts > 0).sort((x, y) => y.pts - x.pts)[0];
    if (top) out.push(`أقوى نقطة: ${top.label}`);
    const weak = b.parts.filter((p) => p.pts < 0).sort((x, y) => x.pts - y.pts)[0];
    if (weak) out.push(`نقطة ضعف ${b.title}: ${weak.label}`);
  }
  out.push(`الفرق ${a.score - b.score} نقطة (${a.score} مقابل ${b.score})`);
  return out;
}
