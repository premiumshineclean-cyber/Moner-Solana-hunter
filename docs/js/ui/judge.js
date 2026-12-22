// One judgement, told the same way on every screen: the score and its ring, the
// plain recommendation and what would change it, how risky, how sure and how
// explosive, why, what the figures rest on, and the levels to trade at. It
// reads the engines' picks (engines/picks.js) and the server's slimmer ones, so
// everything past the score is optional.
import { html, raw } from './dom.js';
import * as f from './format.js';
import { ENTER_MIN, SCORE_BASE, verdictAr, verdictKey, RISK_AR, EXPLOSIVE_AR, sourceAr } from '../engines/score.js';
import { CONFIDENCE_AR } from '../engines/quality.js';
import { factorAr } from '../engines/judge.js';

const clamp = (x, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, Number(x) || 0));
// A word for a level the snapshot names; one it does not know shows nothing.
const word = (map, key) => (Object.hasOwn(map, key) ? map[key] : '');
const svg = (body) => raw(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`);
export const VERDICT_ICON = {
  enter: svg('<circle cx="12" cy="12" r="9"/><path d="M8 12.3l2.8 2.8L16.2 9.6"/>'),
  wait: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5.4l3.4 2"/>'),
  risky: svg('<path d="M12 3.6 2.9 19.4h18.2z"/><path d="M12 10v4.4M12 17v.1"/>'),
};
const SHORT_AR = { enter: 'مناسبة', wait: 'انتظر', risky: 'خطر' };

// --- the ring --------------------------------------------------------------------------
// The outer arc is the score, in the colour of the recommendation, with a notch
// at the score a trade needs to be called suitable. The thin inner arc is how
// complete and fresh the data behind it is.

const TAU = 2 * Math.PI;
const dash = (r, pct) => `${((clamp(pct) / 100) * TAU * r).toFixed(1)} ${(TAU * r).toFixed(1)}`;
const NOTCH = (() => {
  const a = (ENTER_MIN / 100) * TAU;
  const pt = (r) => [60 + r * Math.sin(a), 60 - r * Math.cos(a)].map((x) => x.toFixed(1));
  const [[x1, y1], [x2, y2]] = [pt(47), pt(57)];
  return { x1, y1, x2, y2 };
})();

export function ring(p, size = 'lg') {
  const key = verdictKey(p);
  const score = Math.round(clamp(p.score));
  const conf = Number.isFinite(p.confidence?.pct) ? Math.round(clamp(p.confidence.pct)) : null;
  return html`<div class="ring ${size} v-${key}" role="img" aria-label="التقييم ${score} من 100، ${verdictAr(key)}${conf === null ? '' : `، والثقة بالبيانات ${conf}%`}">
    <svg viewBox="0 0 120 120" aria-hidden="true">
      <circle class="r-track" cx="60" cy="60" r="52"></circle>
      <circle class="r-score" cx="60" cy="60" r="52" stroke-dasharray="${dash(52, score)}" transform="rotate(-90 60 60)"></circle>
      <line class="r-notch" x1="${NOTCH.x1}" y1="${NOTCH.y1}" x2="${NOTCH.x2}" y2="${NOTCH.y2}"></line>
      ${conf === null ? '' : html`<circle class="r-ctrack" cx="60" cy="60" r="41"></circle><circle class="r-conf" cx="60" cy="60" r="41" stroke-dasharray="${dash(41, conf)}" transform="rotate(-90 60 60)"></circle>`}
    </svg>
    <span class="r-num"><b class="num">${score}</b><small>من 100</small></span>
  </div>`;
}

// The score on a list row, with its recommendation in a word.
export function scorePill(p) {
  const key = verdictKey(p);
  return html`<span class="spill v-${key}" title="${verdictAr(key)}"><b class="num">${Math.round(clamp(p.score))}</b><small>${SHORT_AR[key]}</small></span>`;
}

// --- the recommendation -------------------------------------------------------------------

// Reasons come with or without a full stop of their own; the line gets one each.
const sentences = (xs) => xs.map((x) => `${x.trim().replace(/\.+$/, '')}.`).join(' ');

export function verdictStrip(p) {
  const key = verdictKey(p);
  const why = (p.verdict?.why || []).filter((x) => typeof x === 'string' && x).slice(0, 2);
  const need = key === 'enter' ? '' : p.verdict?.need;
  return html`<div class="say v-${key}">
    <p class="say-word">${VERDICT_ICON[key]}<b>${verdictAr(key)}</b></p>
    ${key !== 'enter' && why.length ? html`<p class="say-why">${sentences(why)}</p>` : ''}
    ${need ? html`<p class="say-need"><span>شو بيغيّرها:</span> ${need}</p>` : ''}
  </div>`;
}

const RISK_STEP = { low: 1, medium: 2, high: 3, extreme: 4 };

export function gauges(p) {
  const step = word(RISK_STEP, p.risk?.level) || 0;
  const c = Number.isFinite(p.confidence?.pct) ? p.confidence : null;
  const e = Number.isFinite(p.explosive?.score) ? p.explosive : null;
  if (!step && !c && !e) return '';
  return html`<dl class="gauges">
    ${step ? html`<div><dt>المخاطرة</dt><dd>${word(RISK_AR, p.risk.level)}</dd><span class="steps s${step}" aria-hidden="true"><i></i><i></i><i></i><i></i></span></div>` : ''}
    ${c ? html`<div><dt>الثقة بالبيانات</dt><dd>${word(CONFIDENCE_AR, c.level)} <span class="num">${Math.round(c.pct)}%</span></dd><span class="bar conf" aria-hidden="true"><i style="inline-size:${clamp(c.pct)}%"></i></span></div>` : ''}
    ${e ? html`<div><dt>قابلية الانفجار</dt><dd>${word(EXPLOSIVE_AR, e.level)} <span class="num">${Math.round(e.score)}</span></dd><span class="bar boom" aria-hidden="true"><i style="inline-size:${clamp(e.score)}%"></i></span></div>` : ''}
  </dl>`;
}

// --- why ---------------------------------------------------------------------------------

const pts = (x) => { const a = Math.abs(x); return `${x < 0 ? '−' : '+'}${a >= 1 ? Math.round(a) : a.toFixed(1)}`; };
const line = (x) => html`<li><span class="pt num ${x.pts < 0 ? 'down' : 'up'}">${pts(x.pts)}</span><span>${x.label}</span></li>`;
const good = (p) => (p.parts || []).filter((x) => x.pts > 0 && x.label).sort((a, b) => b.pts - a.pts);
const weak = (p) => (p.parts || []).filter((x) => x.pts < 0 && x.label).sort((a, b) => a.pts - b.pts);

export function reasons(p, { up = 4, down = 3 } = {}) {
  const g = good(p).slice(0, up);
  const w = weak(p).slice(0, down);
  return html`
    ${g.length ? html`<h3 class="why-h">شو رفع الدرجة</h3><ul class="why">${g.map(line)}</ul>` : ''}
    ${w.length ? html`<h3 class="why-h">شو نزّلها</h3><ul class="why">${w.map(line)}</ul>` : ''}`;
}

// The ceilings: things no other merit makes up for.
export function ceilings(p) {
  const list = (p.limits || []).filter((x) => x?.text);
  if (!list.length) return '';
  return html`<h3 class="why-h">شو موقّفها</h3><ul class="holds">${list.map((x) => html`<li>${x.text}${Number.isFinite(x.cap) ? html` <small>سقفها <span class="num">${x.cap}</span></small>` : ''}</li>`)}</ul>`;
}

// What is not known, and what is known but old. The phone's picks name the
// fields; the server sends their Arabic names.
const names = (xs) => (xs || []).map((x) => (typeof x === 'string' ? x : x?.ar)).filter(Boolean);
export function gaps(p) {
  const miss = names(p.confidence?.missing);
  const old = names(p.confidence?.stale);
  if (!miss.length && !old.length) return '';
  return html`<p class="gaps">${miss.length ? html`<span><b>ما عرفنا:</b> ${miss.slice(0, 5).join('، ')}${miss.length > 5 ? ` و${miss.length - 5} غيرها` : ''}.</span>` : ''}${old.length ? html`<span><b>بيانات قديمة:</b> ${old.slice(0, 4).join('، ')}.</span>` : ''} كل نقص بيخفّض الثقة.</p>`;
}

export function explosiveWhy(p) {
  const why = (p.explosive?.why || []).filter((x) => typeof x === 'string');
  return why.length ? html`<p class="boom-why"><b>قابلية الانفجار ${word(EXPLOSIVE_AR, p.explosive.level)}:</b> ${why.join('، ')}.</p>` : '';
}

// How coins judged like this one did, measured by the server.
export function oddsLine(p, { none = false } = {}) {
  const o = p.odds;
  if (!o || !Number.isFinite(o.upPct)) return none ? html`<p class="odds muted">لسا ما في سجل كافي لعملات بهالدرجة لنقيس عليه.</p>` : '';
  return html`<p class="odds"><b class="num">${Math.round(o.upPct)}%</b> من العملات اللي أخدت متل هالدرجة طلعت 50% قبل ما تنزل 30% <span class="muted">(من ${f.count(o.n, f.COINS)}${Number.isFinite(o.medHi) && Number.isFinite(o.medLo) ? html`، وبالوسط وصلت <span class="num">${f.pct(o.medHi, 0)}</span> ونزلت <span class="num">${f.pct(o.medLo, 0)}</span>` : ''})</span></p>`;
}

// Every factor with its points, source and age, and every source read.
export function factorsTable(p) {
  const parts = p.parts || [];
  if (!parts.length) return '';
  const src = p.confidence?.sources || [];
  const max = Math.max(1, ...parts.map((x) => Math.abs(x.pts)));
  return html`<details class="factors" data-k="factors-${p.id || p.kind}">
    <summary>كل العوامل ومن وين إجت</summary>
    <p class="fine">${p.kind === 'meme' && p.verdict ? html`بتبلّش من <span class="num">${SCORE_BASE}</span>، وكل عامل بيزيد أو بينقّص. ` : ''}${Number.isFinite(p.raw) && p.raw > p.score ? html`المجموع <span class="num">${p.raw}</span>، بس وقفت عند <span class="num">${Math.round(p.score)}</span> بسبب السقف. ` : ''}العلامة على الحلقة عند <span class="num">${ENTER_MIN}</span>: من عندها بتصير مناسبة للدخول، والخط الرفيع جوّا هو الثقة بالبيانات.</p>
    <ul class="factor-list">${parts.map((x) => html`<li>
      <span class="fl-name">${x.name || factorAr(p.kind, x.key)}</span><b class="num ${x.pts > 0 ? 'long-t' : x.pts < 0 ? 'short-t' : 'muted'}">${x.pts === 0 ? '0' : pts(x.pts)}</b>
      <span class="fl-bar ${x.pts < 0 ? 'neg' : 'pos'}" aria-hidden="true"><i style="inline-size:${((Math.abs(x.pts) / max) * 100).toFixed(0)}%"></i></span>
      <small>${x.label || ''}${x.src ? html` · ${sourceAr(x.src)}${x.at ? ` ${f.ago(x.at)}` : ''}` : ''}${x.conflict ? html` · <b class="warn-t">المصادر اختلفت، أخدنا الأسوأ</b>` : ''}</small>
    </li>`)}</ul>
    ${src.length ? html`<p class="fine">المصادر: ${src.map((s, i) => html`${i ? '، ' : ''}${s.ar || sourceAr(s.id)}${s.at ? ` (${f.ago(s.at)})` : ''}`)}.</p>` : ''}
  </details>`;
}

// The whole judgement for a page about one trade (its plan has a place of its own there).
export function judgement(p, { title = 'التقييم والتوصية' } = {}) {
  return html`<section class="judge" aria-label="${title}">
    <div class="judge-top">${ring(p, 'md')}${verdictStrip(p)}</div>
    ${gauges(p)}
    ${reasons(p)}
    ${ceilings(p)}
    ${gaps(p)}
    ${explosiveWhy(p)}
    ${p.kind === 'perp' ? '' : oddsLine(p, { none: true })}
    ${factorsTable(p)}
  </section>`;
}

// --- the levels ------------------------------------------------------------------------------

const LABEL_GAP = 19; // share of the line one label needs

// Stop, entry and targets on one line, to scale. Logarithmic, so a stop 30%
// below and a 4x target both stay readable.
export function priceLine(p) {
  const L = p.levels;
  const far = (L?.targets || []).map((t) => t.px).filter((x) => x > 0);
  if (!(L?.entry > 0) || !(L.stop > 0) || !far.length) return '';
  const last = far[far.length - 1];
  const all = [L.stop, L.entry, ...far, L.now].filter((x) => x > 0);
  const lo = Math.log(Math.min(...all));
  const hi = Math.log(Math.max(...all));
  if (!(hi > lo)) return '';
  const at = (x) => ((Math.log(x) - lo) / (hi - lo)) * 100;
  const span = (a, b, cls) => { const [x, y] = [at(a), at(b)].sort((m, n) => m - n); return html`<i class="${cls}" style="left:${x.toFixed(1)}%;width:${(y - x).toFixed(1)}%"></i>`; };
  const moved = L.now > 0 && Math.abs(L.now / L.entry - 1) > 0.02;
  const placed = [];
  for (const [x, text, cls] of [[L.stop, 'الوقف', 'stop'], [L.entry, 'الدخول', 'entry'], [last, far.length > 1 ? 'آخر هدف' : 'الهدف', 'target'], moved ? [L.now, 'هلق', 'now'] : null, far.length > 1 ? [far[0], 'أول هدف', 'target'] : null].filter(Boolean)) {
    if (placed.every((q) => Math.abs(q.pos - at(x)) >= LABEL_GAP)) placed.push({ pos: at(x), text, cls });
  }
  return html`<div class="pline" role="img" aria-label="الوقف ${f.price(L.stop)}، الدخول ${f.price(L.entry)}، آخر هدف ${f.price(last)}${moved ? `، السعر هلق ${f.price(L.now)}` : ''}">
    <span class="pl-bar">${span(L.stop, L.entry, 'risk')}${span(L.entry, last, 'gain')}${far.map((x) => html`<b class="tick" style="left:${at(x).toFixed(1)}%"></b>`)}<b class="mark" style="left:${at(L.entry).toFixed(1)}%"></b>${moved ? html`<b class="now" style="left:${at(L.now).toFixed(1)}%"></b>` : ''}</span>
    ${placed.map((q) => html`<small class="${q.cls}" style="${q.pos <= 8 ? 'left:0' : q.pos >= 92 ? 'right:0' : `left:${q.pos.toFixed(1)}%;transform:translateX(-50%)`}">${q.text}</small>`)}
  </div>`;
}

const cell = (label, value, sub, cls = '') => html`<div><dt>${label}</dt><dd class="num ${cls}">${value}</dd><small>${sub}</small></div>`;
const rrText = (x) => (Number.isFinite(x) ? html`العائد/المخاطرة <span class="num">${x.toFixed(1)}</span>` : '');

export function levels(p) {
  const L = p.levels;
  const pl = p.plan;
  if (p.kind === 'perp' && pl) {
    const dir = (p.side || pl.side) === 'long' ? 1 : -1;
    const tp = pl.entry > 0 && pl.target > 0 ? ((pl.target - pl.entry) / pl.entry) * 100 * dir : NaN;
    return html`<dl class="lvls">
      ${cell('الدخول', f.price(pl.entry), Number.isFinite(pl.limitEntry) ? html`أو أمر محدد <span class="num">${f.price(pl.limitEntry)}</span>` : 'السعر الحالي')}
      ${cell('الوقف', f.price(pl.stop), html`<span class="num">−${pl.stopPct.toFixed(2)}%</span>`, 'short-t')}
      ${cell('الهدف', f.price(pl.target), html`${Number.isFinite(tp) ? html`<span class="num">+${tp.toFixed(2)}%</span> · ` : ''}${rrText(pl.rrNet)}`, 'long-t')}
    </dl>${priceLine(p)}`;
  }
  const zone = L?.lo > 0 && L?.hi > 0 ? L : pl?.zone;
  const entry = L?.entry ?? pl?.entry;
  const stop = L?.stop ?? pl?.stop;
  if (!(entry > 0) || !(stop > 0)) return '';
  const first = L?.targets?.[0];
  const stopPct = Number.isFinite(L?.stopPct) ? L.stopPct : pl?.slPct;
  return html`<dl class="lvls">
    ${cell(zone ? 'منطقة الدخول' : 'الدخول', zone ? `${f.price(zone.lo)}–${f.price(zone.hi)}` : f.price(entry), pl?.stageText || (zone ? 'ما تشتري فوقها' : 'السعر الحالي'))}
    ${cell('الوقف', f.price(stop), Number.isFinite(stopPct) ? html`<span class="num">−${Math.round(stopPct)}%</span>` : '', 'short-t')}
    ${first ? cell('أول هدف', f.price(first.px), html`<span class="num">${first.x.toFixed(first.x % 1 ? 1 : 0)}x</span> · ${rrText(L.rr)}`, 'long-t') : cell('الخروج', '2x', 'بيع النص واسحب رأس مالك', 'long-t')}
  </dl>${priceLine(p)}`;
}

// --- the leverage table --------------------------------------------------------------------------

export const LEV_AR = { safe: 'آمنة', tight: 'ضيّقة', 'liq-first': 'خطر', unavailable: 'مش متاحة' };
const roe = (x) => (Number.isFinite(x) ? `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x) >= 10 ? Math.round(Math.abs(x)) : Math.abs(x).toFixed(1)}%` : '—');

export function levTable(lev, plan) {
  const rows = lev?.rows || [];
  if (!rows.length) return '';
  // The server of an earlier version marks no row: the highest safe one was its advice.
  const pick = rows.find((r) => r.pick) || (rows.some((r) => 'pick' in r) ? null : rows.filter((r) => r.status === 'safe').pop()) || null;
  const risk = rows.find((r) => r.riskUsd)?.riskUsd;
  const danger = rows.some((r) => r.status === 'liq-first');
  return html`
    <table class="lev-table">
      <caption>الرافعة على Phantom Perps <span class="muted">· أقصاها لهالسوق <span class="num">${f.lev(lev.maxLeverage)}</span></span></caption>
      <thead><tr><th scope="col">الرافعة</th><th scope="col">التصفية</th><th scope="col">عند الوقف</th><th scope="col">عند الهدف</th><th scope="col">الحالة</th></tr></thead>
      <tbody>${rows.map((r) => (r.status === 'unavailable'
        ? html`<tr class="lev-off"><th scope="row"><span class="num">${r.lev}×</span></th><td colspan="3">أعلى من أقصى رافعة لهالسوق</td><td><span class="lev-badge unavailable">${LEV_AR.unavailable}</span></td></tr>`
        : html`<tr class="${r === pick ? 'lev-pick' : ''}"><th scope="row"><span class="num">${r.lev}×</span><small>${r === pick ? 'المقترحة' : html`هامش <span class="num">${f.money(r.margin)}</span>`}</small></th>
          <td><span class="num">${f.price(r.liq)}</span><small class="num">${Number.isFinite(r.liqPct) ? `${r.liqPct.toFixed(1)}%` : ''}</small></td>
          <td class="num short-t">${r.status === 'liq-first' ? '−100%' : roe(r.stopRoe)}</td><td class="num long-t">${roe(r.targetRoe)}</td>
          <td><span class="lev-badge ${word(LEV_AR, r.status) ? r.status : 'unavailable'}">${word(LEV_AR, r.status)}</span></td></tr>`))}</tbody>
    </table>
    <p class="fine">${pick ? html`<b>المقترحة <span class="num">${pick.lev}×</span></b>: هامش <span class="num">${f.money(pick.margin)}</span>${Number.isFinite(pick.ratio) ? html`، والتصفية أبعد من الوقف بـ<span class="num">${pick.ratio.toFixed(1)}</span> مرات` : ''}. ` : html`<b>ولا وحدة من هالرافعات آمنة لهالوقف.</b> `}${Number.isFinite(risk) ? html`خسارتك عند الوقف <span class="num">${f.money(risk)}</span> بكل رافعة لأن الحجم محسوب منها؛ الرافعة بتغيّر الهامش وبُعد التصفية بس. ` : ''}النسب من الهامش بعد الرسوم${pick && Number.isFinite(pick.feeRoe) ? html` (الرسوم <span class="num">${roe(pick.feeRoe).replace('+', '')}</span> على المقترحة)` : ''}.${danger ? ' «خطر» يعني بتتصفّى قبل ما يوصل السعر للوقف.' : ''}${plan?.safeLeverage ? html` أعلى رافعة آمنة بالضبط <span class="num">${f.lev(plan.safeLeverage)}</span>.` : ''}</p>`;
}
