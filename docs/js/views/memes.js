import { html, toast } from '../ui/dom.js';
import * as f from '../ui/format.js';
import { state } from '../state.js';
import { memeRow, progressLine, errorNote, disclaimer } from '../ui/parts.js';
import { rerender } from '../ui/bus.js';
import { isMint } from '../data/solana.js';

let filter = 'all';
const FILTERS = [['all', 'الكل'], ['ok', 'لم تفشل في الفحص'], ['zone', 'قرب منطقة دخول'], ['new', 'عمرها أقل من يوم'], ['trending', 'رائجة']];

function pass(r) {
  if (filter === 'ok') return r.screen && r.screen.level !== 'avoid';
  if (filter === 'zone') return ['zone', 'zoneQuiet', 'wait'].includes(r.plan?.stage);
  if (filter === 'new') return r.ageMin !== null && r.ageMin < 1440;
  if (filter === 'trending') return r.tags?.includes('trending') || r.tags?.includes('top-boost');
  return true;
}

export function render() {
  const data = state.memes;
  const rows = (data?.rows || []).filter(pass);
  const others = (data?.others || []).filter(pass);
  return html`
    <h1>صيد عملات الميم</h1>
    <div class="brief-meta">
      <span>سولانا</span>
      ${data ? html`<span>${data.kept} من ${f.count(data.seen, f.COINS)} عبرت الفلاتر</span><span>${f.ago(data.at)}</span>` : ''}
    </div>
    <form class="field" data-submit="check-token" autocomplete="off">
      <label for="ca">افحص عملة بعنوان العقد</label>
      <div class="btn-row" style="margin:0">
        <input id="ca" name="ca" class="ltr" inputmode="text" placeholder="الصق عنوان العقد (CA)" spellcheck="false" required>
        <button class="btn primary" type="submit">افحص</button>
      </div>
    </form>
    ${state.memesBusy ? progressLine(state.progress) : ''}
    ${state.memesError ? errorNote(state.memesError, 'scan-memes') : ''}
    ${!data && !state.memesBusy ? html`<div class="empty"><p>ما في نتائج بعد.</p><button class="btn primary" data-act="scan-memes">ابحث عن عملات الآن</button></div>` : ''}
    ${data ? html`
      <div class="chips" role="group" aria-label="تصفية العملات">
        ${FILTERS.map(([v, label]) => html`<button class="chip" data-act="meme-filter" data-v="${v}" aria-pressed="${String(filter === v)}">${label}</button>`)}
      </div>
      ${rows.length ? html`<ul class="rows">${rows.map((r) => html`<li>${memeRow(r)}</li>`)}</ul>` : html`<p class="muted">لا توجد عملات بهذا التصنيف.</p>`}
      ${others.length ? html`
        <h2>عملات لم تُفحص بعد</h2>
        <p class="fine">رتبتها أقل في الزخم، فلم تدخل الفحص الأمني التلقائي. افتح أي عملة لفحصها.</p>
        <ul class="rows">${others.slice(0, 20).map((r) => html`<li>${memeRow(r)}</li>`)}</ul>` : ''}
      <div class="btn-row"><button class="btn" data-act="scan-memes" ${state.memesBusy ? 'disabled' : ''}>ابحث من جديد</button></div>` : ''}
    <p class="fine">الفحص الأمني نسخة حرفية من قواعدك في meme-coin-hunter: صلاحية السك والتجميد، السيولة، أعلى 10 حاملين، المطوّر، المحافظ المجمّعة وغيرها. «اجتازت الفحص» لا تعني أنها آمنة.</p>
    ${disclaimer()}`;
}

export const actions = {
  'meme-filter': (el) => { filter = el.dataset.v; rerender(); },
};

export const submits = {
  'check-token': (form) => {
    const ca = String(new FormData(form).get('ca') || '').trim();
    if (!isMint(ca)) { toast('هذا ليس عنوان عقد سولانا صالح', 'warn'); return; }
    location.hash = `#/meme/${encodeURIComponent(ca)}`;
  },
};
