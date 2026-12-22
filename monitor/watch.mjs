// What the monitor does besides sending new signals: it follows every signal it
// sent as a paper trade and reports the result, sends one digest a day, and
// watches the user's own Hyperliquid positions (read-only, from HL_ADDRESS).
// Pure functions: scan.mjs fetches the data and sends the messages.
import { paperFromPlan, ACTIVE, PAPER } from '../docs/js/engines/paper.js';
import { protection, advise, periodResult, lossLimitHit } from '../docs/js/engines/positions.js';
import { PHANTOM_FEE_PCT } from '../docs/js/engines/perps.js';
import { strategyById, tfLabel } from '../docs/js/ta/strategies.js';
import * as f from '../docs/js/ui/format.js';

export const TRACK_KEEP = 60;
export const LEDGER_KEEP = 300;
const WEEK = 7 * 86_400_000;
const QUALITY_RANK = { weak: 0, medium: 1, strong: 2 };
const DISCLAIMER = 'ليست نصيحة مالية.';
const link = (url, path) => (url ? `${url}#/${path}` : '');
const strategyName = (id) => strategyById(id)?.name || id;
const lines = (...a) => a.filter(Boolean).join('\n');

// --- results of the signals that were sent -------------------------------

// `judgeOf(r)` gives the pick a signal was judged as: its score and points stay
// with the trade, so results can be compared with what was thought of it.
export function trackDelivered(state, results, now = Date.now(), judgeOf = () => null) {
  const list = state.tracked || (state.tracked = []);
  let added = 0;
  for (const r of results) {
    const j = judgeOf(r);
    const t = paperFromPlan(r, { now, auto: true, feePct: PHANTOM_FEE_PCT, score: j?.score ?? null, factors: j?.points || null });
    if (t && j?.verdict) t.verdict = j.verdict.key;
    if (!t || list.some((x) => x.id === t.id)) continue;
    list.push(t);
    added += 1;
  }
  // Keep the newest active trades. Finished ones stay until their result is sent.
  const active = list.filter((t) => ACTIVE.has(t.status));
  if (active.length > TRACK_KEEP) {
    const drop = new Set(active.sort((a, b) => a.createdAt - b.createdAt).slice(0, active.length - TRACK_KEEP).map((t) => t.id));
    state.tracked = list.filter((t) => !drop.has(t.id));
  }
  return added;
}

export const outcomeKey = (t) => `out|${t.id}`;

const CLOSED = { tp: '✅ الهدف تحقق', sl: '❌ ضرب الوقف', be: '➖ رجع لسعر الدخول بعد الهدف الأول', time: '⏱ انتهى الوقت' };

export function outcomeMessage(t, url) {
  const head = `${t.coin} ${f.SIDE_AR[t.side]} — ${strategyName(t.strategy)}`;
  if (t.status === 'expired') {
    return lines(`⏳ نتيجة إشارة ${head}`, `الأمر المحدد عند ${f.price(t.entry)} ما تنفّذ خلال ${PAPER.pendingBars} شموع، فما في صفقة.`, link(url, 'paper'), DISCLAIMER);
  }
  if (t.status === 'missed') {
    return lines(`🏃 نتيجة إشارة ${head}`, 'السعر وصل للهدف قبل ما يتنفّذ الأمر المحدد، فما في صفقة. لا تطارده.', link(url, 'paper'), DISCLAIMER);
  }
  const took = Number.isFinite(t.filledAt) && Number.isFinite(t.exitAt) ? ` خلال ${f.duration(t.exitAt - t.filledAt)}` : '';
  return lines(
    `${CLOSED[t.reason] || 'انتهت'}: ${head}`,
    `النتيجة ${f.r(t.R)} بعد الرسوم`,
    t.marks ? `أقصى ربح مرّت فيه ${f.r(t.mfeR, 1)}، وأقصى خسارة ${f.r(t.maeR, 1)}` : '',
    `الدخول ${f.price(t.entry)} ← الخروج ${f.price(t.exitPx)}${took}`,
    link(url, 'paper'),
    DISCLAIMER,
  );
}

// Finished trades whose result was not sent yet. Read-only, like collectMessages.
export function collectOutcomes(state, url = '') {
  const seen = state.seen || {};
  return (state.tracked || [])
    .filter((t) => t.sent !== false && !ACTIVE.has(t.status) && !seen[outcomeKey(t)])
    .map((t) => ({ key: outcomeKey(t), text: outcomeMessage(t, url) }));
}

// Trades whose result went out move to the ledger, the monitor's track record.
export function settleOutcomes(state, deliveredKeys) {
  const done = new Set(deliveredKeys);
  const ledger = state.ledger || (state.ledger = []);
  const keep = [];
  for (const t of state.tracked || []) {
    // A trade whose signal was never sent has no result message to wait for.
    if (!ACTIVE.has(t.status) && (t.sent === false || done.has(outcomeKey(t)))) {
      ledger.push({
        id: t.id, coin: t.coin, side: t.side, strategy: t.strategy, quality: t.quality, status: t.status, reason: t.reason, R: t.R, exitAt: t.exitAt,
        ...(t.marks ? { mfeR: t.mfeR, maeR: t.maeR, marks: t.marks } : {}),
        ...(Number.isFinite(t.score) ? { score: t.score, f: t.f || null, verdict: t.verdict || null } : {}),
      });
    } else keep.push(t);
  }
  state.tracked = keep;
  if (ledger.length > LEDGER_KEEP) state.ledger = ledger.slice(-LEDGER_KEEP);
}

export function ledgerStats(ledger = [], since = 0) {
  const recent = ledger.filter((x) => x.exitAt >= since);
  const closed = recent.filter((x) => x.status === 'closed' && Number.isFinite(x.R));
  const wins = closed.filter((x) => x.R > 0).length;
  return {
    n: closed.length,
    wins,
    winRate: closed.length ? (wins / closed.length) * 100 : 0,
    sumR: closed.reduce((s, x) => s + x.R, 0),
    notFilled: recent.filter((x) => x.status === 'expired' || x.status === 'missed').length,
  };
}

// --- daily digest ------------------------------------------------------------

export const digestKey = (now) => `digest|${new Date(now).toISOString().slice(0, 10)}`;

export function digestDue(state, now = Date.now(), hourUtc = 6) {
  return new Date(now).getUTCHours() >= hourUtc && !state.seen?.[digestKey(now)];
}

export function digestMessage({ perps, state, now = Date.now(), url = '', extra = [] }) {
  const results = perps?.results || [];
  const btc = results.find((r) => r.coin === 'BTC');
  const valid = results
    .filter((r) => r.signal?.status === 'valid' && r.plan && (QUALITY_RANK[r.quality] ?? 0) >= 1)
    .sort((a, b) => (QUALITY_RANK[b.quality] ?? 0) - (QUALITY_RANK[a.quality] ?? 0));
  const top = valid.slice(0, 3).map((r) => `${r.coin} ${r.plan.side === 'long' ? 'شراء' : 'بيع'} (${f.QUALITY_AR[r.quality]})`);
  const s = ledgerStats(state.ledger, now - WEEK);
  const open = (state.tracked || []).filter((t) => ACTIVE.has(t.status)).length;
  const record = s.n ? `${f.count(s.n, f.TRADES)} مغلقة، ${Math.round(s.winRate)}% ربح، ${f.r(s.sumR)}` : 'ما في نتائج مغلقة بعد';
  return lines(
    `☀️ ملخص ${f.day(now)}`,
    btc ? `BTC ${f.price(btc.price)} (24 ساعة ${f.pct(btc.change24h)}) — الاتجاه اليومي ${f.TREND_AR[btc.trend?.high] ?? '—'}` : '',
    `إشارات صالحة الآن: ${valid.length}${top.length ? ` — ${top.join('، ')}` : ''}`,
    `نتائج إشاراتي آخر 7 أيام: ${record}${s.notFilled ? ` | ما تنفّذت: ${s.notFilled}` : ''} | مفتوحة الآن: ${open}`,
    ...extra,
    url,
    DISCLAIMER,
  );
}

// --- the user's own positions ------------------------------------------------

// Alerts about the account's open positions, compared with the previous run's
// snapshot. `prev` undefined means a first run: existing positions are known,
// not new. `analyses` (coin → scan result) adds the exit and profit rules of the
// positions advisor. Read-only: returns the items not in `seen` and the snapshot.
export function positionAlerts({ account, orders = [], mids = {}, prev, seen = {}, now = Date.now(), config = {}, url = '', analyses = {} }) {
  const liqAlertPct = config.liqAlertPct ?? 3;
  const remindMs = (config.remindHours ?? 2) * 3_600_000;
  const snapshot = {};
  const items = [];
  const push = (key, text, extraKeys = []) => { if (!seen[key]) items.push({ key, text, extraKeys }); };
  const tail = [link(url, 'positions'), DISCLAIMER];
  for (const p of account?.positions || []) {
    const k = `${p.coin}|${p.side}`;
    const openedAt = prev?.[k]?.openedAt ?? now;
    snapshot[k] = { openedAt };
    const dir = p.side === 'long' ? 1 : -1;
    const mark = Number(mids?.[p.coin]) > 0 ? Number(mids[p.coin]) : p.entryPx;
    const prot = protection(p, orders, mark);
    const hasStop = Number.isFinite(prot.stopPx);
    const liqPct = p.liquidationPx > 0 ? (((mark - p.liquidationPx) * dir) / mark) * 100 : null;
    const name = `${p.coin} ${f.SIDE_AR[p.side]}`;
    const noStopKey = `pos-nostop|${k}|${openedAt}`;
    if (prev && !prev[k]) {
      const stopLine = hasStop
        ? `الوقف ${f.price(prot.stopPx)}${prot.stopCoverage < 0.99 ? ` (بيغطي ${Math.round(prot.stopCoverage * 100)}% بس من المركز)` : ''}`
        : '⚠️ بلا وقف خسارة: ضع وقف قبل أي شي، والتطبيق بيقترح لك مستوى.';
      push(`pos-open|${k}|${openedAt}`, lines(
        `📥 مركز جديد: ${name} ${f.lev(p.leverage)}`,
        `الدخول ${f.price(p.entryPx)}${p.liquidationPx > 0 ? ` | التصفية ${f.price(p.liquidationPx)}${liqPct !== null ? ` (على بعد ${liqPct.toFixed(2)}%)` : ''}` : ''}`,
        stopLine,
        ...tail,
      ), hasStop ? [] : [noStopKey]);
    } else if (!hasStop) {
      push(noStopKey, lines(`⚠️ ${name} بلا وقف خسارة.`, 'ضع وقف الآن، والتطبيق بيقترح لك مستوى خلف آخر قاع أو قمة.', ...tail));
    }
    const analysis = analyses?.[p.coin] || null;
    for (const it of advise({ position: p, markPx: mark, orders, analysis }).items) {
      if (it.code === 'exit-signal') {
        push(`pos-exit|${k}|${openedAt}|${analysis.signal.time}`, lines(
          `🔁 ${name}: إشارة «${strategyName(it.strategy)}» (${f.QUALITY_AR[it.quality]}) عكس مركزك، والاتجاه على فريم ${tfLabel(it.tf)} ضدك كمان.`,
          'القاعدة: اطلع أو صغّر المركز.',
          ...tail,
        ));
      } else if (it.code === 'take-partial') {
        push(`pos-tp|${k}|${openedAt}`, lines(
          `💰 ${name}: ربحك ${f.r(it.r, 1)}.`,
          it.hasStop ? `القاعدة: سكّر نص المركز وارفع الوقف لـ ${f.price(it.px)} (+1R).` : 'القاعدة: سكّر نص المركز، وحط وقف يحفظ لك +1R.',
          ...tail,
        ));
      } else if (it.code === 'move-be') {
        push(`pos-be|${k}|${openedAt}`, lines(`🛡 ${name}: ربحك تجاوز 1R.`, `انقل الوقف لسعر الدخول ${f.price(it.px)} لتصير الصفقة بلا خسارة.`, ...tail));
      }
    }
    if (liqPct !== null && liqPct < liqAlertPct) {
      push(`pos-liq|${k}|${openedAt}|${Math.floor(now / remindMs)}`, lines(
        `🚨 ${name}: التصفية على بعد ${liqPct.toFixed(2)}% بس`,
        `السعر ${f.price(mark)} | التصفية ${f.price(p.liquidationPx)}. صغّر المركز أو زِد الهامش.`,
        ...tail,
      ));
    }
  }
  for (const [k, v] of Object.entries(prev || {})) {
    if (snapshot[k]) continue;
    const [coin, side] = k.split('|');
    push(`pos-closed|${k}|${v.openedAt}`, lines(`📤 تسكّر مركز ${coin} ${f.SIDE_AR[side] || side}. النتيجة الحقيقية بصفحة «مراكزي».`, ...tail));
  }
  return { items, snapshot };
}

// One alert per UTC day once the round trips closed in the last 24 hours lost
// `dailyLossPct` of the account (0 turns it off).
export function lossLimitAlert({ trips, accountValue, now = Date.now(), config = {}, seen = {}, url = '' }) {
  const limit = config.dailyLossPct ?? 3;
  const r = periodResult(trips, now - 86_400_000);
  if (!lossLimitHit(r, accountValue, limit)) return [];
  const key = `pos-dayloss|${new Date(now).toISOString().slice(0, 10)}`;
  if (seen[key]) return [];
  return [{ key, text: lines(
    `🛑 خسارتك المحققة آخر 24 ساعة ${f.money(r.net)} (${((-r.net / accountValue) * 100).toFixed(1)}% من الحساب، والحد ${limit}%).`,
    'القاعدة: وقّف تداول لليوم. الخسارة ورا الخسارة بتجي من القرارات العصبية، والسوق لساته هون بكرة.',
    link(url, 'positions'),
    DISCLAIMER,
  ) }];
}
