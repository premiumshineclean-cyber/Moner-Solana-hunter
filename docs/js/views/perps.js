import { html } from '../ui/dom.js';
import * as f from '../ui/format.js';
import { state } from '../state.js';
import { perpTicket, coinRow, progressLine, errorNote, disclaimer } from '../ui/parts.js';
import { rerender } from '../ui/bus.js';
import { tfLabel } from '../ta/strategies.js';
import { PHANTOM_FEE_PCT } from '../engines/perps.js';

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
      ${sig.length ? sig.map((r) => perpTicket(r)) : html`<p class="muted">لا توجد إشارة بهذا التصنيف الآن.</p>`}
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
