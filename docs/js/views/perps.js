import { html } from '../ui/dom.js';
import * as f from '../ui/format.js';
import { state, currentPaused } from '../state.js';
import { strategyById } from '../ta/strategies.js';
import { perpTicket, coinRow, progressLine, errorNote, disclaimer } from '../ui/parts.js';
import { rerender } from '../ui/bus.js';
import { tfLabel } from '../ta/strategies.js';
import { PHANTOM_FEE_PCT } from '../engines/perps.js';
import { perpScores } from '../phonePicks.js';

// What the scan as a whole says before any single ticket: how much history was
// tested, what the Bitcoin filter blocked, which signals are one bet, and the
// total risk if every signal were taken.
function evidencePanel(data) {
  const lines = [];
  if (data.history?.bars) lines.push(html`<li>الاختبار التاريخي على حوالي <span class="num">${data.history.days}</span> يوم (<span class="num">${data.history.bars}</span> شمعة) لكل سوق، ومجمّع على كل الأسواق.</li>`);
  const modes = Object.entries(data.btcFilter?.modes || {});
  const blocked = modes.filter(([, m]) => m.mode === 'block');
  const warned = modes.filter(([, m]) => m.mode === 'warn');
  if (blocked.length) lines.push(html`<li>فلتر البيتكوين: صفقات عكس اتجاهه اليومي محظورة لـ ${blocked.map(([id, m]) => `${strategyById(id)?.name || id} (${m.against.n} صفقة، ${f.r(m.against.expectancyR)})`).join('، ')}، لأنها خسرت تاريخياً.</li>`);
  if (warned.length) lines.push(html`<li>تحذير فقط عكس البيتكوين لـ ${warned.map(([id]) => strategyById(id)?.name || id).join('، ')}: الأدلة ما بتكفي للحظر.</li>`);
  if (modes.length && !blocked.length && !warned.length) lines.push(html`<li>صفقات عكس اتجاه البيتكوين ما أثبتت أنها أسوأ، فما في حظر عليها.</li>`);
  for (const c of data.clusters || []) lines.push(html`<li class="warn-li">${c.members.join('، ')} بيتحركوا مع بعض (ارتباط <span class="num">${Number(c.corr).toFixed(2)}</span>): نفس الرهان، خذ وحدة بس، الأقوى ${c.pick}.</li>`);
  const r = data.risk;
  if (r?.signals) {
    lines.push(r.overCap
      ? html`<li class="warn-li">لو فتحت كل الإشارات الصالحة: مخاطرة <span class="num">${r.totalIfAll}%</span> من الحساب، أكثر من حدك <span class="num">${r.cap}%</span>. افتح <span class="num">${r.maxPositions}</span> بحد أقصى.</li>`
      : html`<li>لو فتحت كل الإشارات الصالحة: مخاطرة <span class="num">${r.totalIfAll}%</span> من الحساب، ضمن حدك <span class="num">${r.cap}%</span>.</li>`);
  }
  const paused = currentPaused();
  if (paused.length) lines.push(html`<li class="warn-li">إشارات موقوفة لأن نتيجتها التجريبية خسرانة: ${paused.map((id) => strategyById(id)?.name || id).join('، ')}. <a href="#/paper">لوحة الاستراتيجيات</a></li>`);
  return lines.length ? html`<ul class="evidence-panel">${lines}</ul>` : '';
}

let filter = 'all';
const FILTERS = [['all', 'الكل'], ['valid', 'الصالحة فقط'], ['long', 'شراء'], ['short', 'بيع']];

export function render() {
  const data = state.perps;
  const res = data?.results || [];
  let sig = res.filter((r) => r.signal && r.plan);
  if (filter === 'valid') sig = sig.filter((r) => r.signal.status === 'valid');
  if (filter === 'long' || filter === 'short') sig = sig.filter((r) => r.signal.side === filter);
  const rest = res.filter((r) => !r.error && !(r.signal && r.plan));
  const failed = res.filter((r) => r.error);
  const scores = perpScores();
  return html`
    <h1>صفقات الرافعة</h1>
    <div class="brief-meta">
      <span>أسواق Phantom Perps</span>
      ${data ? html`<span>فريم ${tfLabel(data.tf)}</span><span>${f.ago(data.at)}</span>` : ''}
    </div>
    ${state.perpsBusy ? progressLine(state.progress) : ''}
    ${state.perpsError ? errorNote(state.perpsError, 'scan-perps') : ''}
    ${!data && !state.perpsBusy ? html`<div class="empty"><p>ما في نتائج بعد.</p><button class="btn primary" data-act="scan-perps">افحص الأسواق الآن</button></div>` : ''}
    ${data ? html`
      <div class="chips" role="group" aria-label="تصفية الإشارات">
        ${FILTERS.map(([v, label]) => html`<button class="chip" data-act="perp-filter" data-v="${v}" aria-pressed="${String(filter === v)}">${label}</button>`)}
      </div>
      ${evidencePanel(data)}
      ${sig.length ? sig.map((r) => perpTicket(r, { pick: scores.get(r.coin) })) : html`<p class="muted">لا توجد إشارة بهذا التصنيف الآن.</p>`}
      <h2>باقي الأسواق</h2>
      <p class="fine">لا توجد إشارة لها الآن. اضغط أي سوق لتشوف الشارت والاختبار التاريخي لكل استراتيجية.</p>
      <ul class="rows">${rest.map((r) => html`<li>${coinRow(r)}</li>`)}</ul>
      ${failed.length ? html`<p class="fine">تعذّر تحليل: ${failed.map((r) => r.coin).join('، ')}</p>` : ''}
      <p class="fine">كل صفقة تحسب رسوم Phantom (${PHANTOM_FEE_PCT}% عند الدخول ومثلها عند الخروج). كلما كان الوقف أقرب، أكلت الرسوم جزءاً أكبر من الربح.</p>
      <div class="btn-row"><button class="btn" data-act="scan-perps" ${state.perpsBusy ? 'disabled' : ''}>أعد فحص الأسواق</button></div>` : ''}
    ${disclaimer()}`;
}

export const actions = {
  'perp-filter': (el) => { filter = el.dataset.v; rerender(); },
};
