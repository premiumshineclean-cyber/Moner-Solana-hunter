// "التداول التجريبي": every signal walked forward on real candles, so the user
// sees whether the signals make money before risking any.
import { html, toast } from '../ui/dom.js';
import * as f from '../ui/format.js';
import { db, setSettings } from '../store.js';
import { strategyStatus } from '../state.js';
import { PAUSE } from '../engines/scoreboard.js';
import { paperList, advancePaper, clearPaper } from '../paperbook.js';
import { paperStats, paperVerdict, PAPER } from '../engines/paper.js';
import { strategyById, tfLabel } from '../ta/strategies.js';
import { equityChart } from '../ui/chart.js';
import { sidePill, disclaimer } from '../ui/parts.js';
import { rerender, currentHash } from '../ui/bus.js';

let charts = [];
let busy = false;
let lastRun = 0;

const REASON = { sl: 'الوقف', tp: 'الهدف', time: 'انتهى الوقت', be: 'الوقف على الدخول' };
const STATUS = { open: 'مفتوحة', pending: 'بانتظار الدخول', missed: 'السعر راح بدون دخول', expired: 'ما تعبّى الأمر', closed: 'مغلقة' };

function advance(force = false) {
  if (busy || (!force && Date.now() - lastRun < 60_000)) return;
  busy = true;
  advancePaper().finally(() => {
    busy = false;
    lastRun = Date.now();
    if (currentHash() === '#/paper') rerender();
  });
}

const STATUS_WORD = { active: 'شغّالة', paused: 'موقوفة تلقائياً', forced: 'شغّالة رغم الخسارة', off: 'موقوفة منك' };
const OVERRIDES = [['', 'تلقائي'], ['on', 'شغّلها'], ['off', 'أوقفها']];

function boardSection() {
  const board = strategyStatus();
  const ov = db.settings.strategyOverride || {};
  return html`
    <h2>لوحة الاستراتيجيات</h2>
    <p class="fine">لكل استراتيجية: نتيجتها بالاختبار التاريخي على كل الأسواق مقابل نتيجتها بالتداول التجريبي. إذا خسرت بعد ${PAUSE.minTrades} صفقة تجريبية، التطبيق بيوقف إشاراتها تلقائياً لحد ما تشغّلها أنت.</p>
    <ul class="board">${board.map((b) => html`<li>
      <div class="top"><b>${b.name}</b><span class="${b.status === 'active' ? 'long-t' : b.status === 'forced' ? '' : 'short-t'}">${STATUS_WORD[b.status]}</span></div>
      <div class="sub">
        <span>تاريخي: ${b.bt?.n ? html`<span class="num">${f.r(b.bt.expectancyR)}</span> · ${f.count(b.bt.n, f.TRADES)}` : 'ما في فحص بعد'}</span>
        <span>تجريبي: ${b.live.n ? html`<span class="num ${b.live.expectancyR >= 0 ? 'long-t' : 'short-t'}">${f.r(b.live.expectancyR)}</span> · ${f.count(b.live.n, f.TRADES)}` : 'ما في صفقات مغلقة بعد'}</span>
      </div>
      <div class="chips" role="group" aria-label="تشغيل ${b.name}">${OVERRIDES.map(([v, label]) => html`<button class="chip" data-act="strat-ov" data-id="${b.id}" data-v="${v}" aria-pressed="${String((ov[b.id] || '') === v)}">${label}</button>`)}</div>
    </li>`)}</ul>`;
}

function verdictNote(s) {
  const v = paperVerdict(s);
  const bt = Number.isFinite(s.btExpectancyR) ? f.r(s.btExpectancyR) : '—';
  if (v === 'early') return html`<div class="note calm">لسا بكير: في ${f.count(s.all.n, f.TRADES)} مغلقة، وبدنا 10 على الأقل لنحكم. خلّي التطبيق يشتغل وارجع بعد كم يوم.</div>`;
  if (v === 'losing') return html`<div class="note danger">الإشارات خسرانة بالتجربة الحية (${f.r(s.all.expectancyR)} للصفقة مقابل ${bt} بالاختبار التاريخي). لا تتداولها بمصاري حقيقية لهلق.</div>`;
  if (v === 'weaker') return html`<div class="note">رابحة بس أضعف من الاختبار التاريخي (${f.r(s.all.expectancyR)} مقابل ${bt}). صغّر المخاطرة لحد ما يتحسن الفرق.</div>`;
  return html`<div class="note calm">الإشارات ماشية متل المتوقع تقريباً (${f.r(s.all.expectancyR)} للصفقة مقابل ${bt} بالاختبار التاريخي). استمر بنفس المخاطرة.</div>`;
}

function activeRow(t) {
  return html`<li class="row compact">
    <div class="name"><a href="#/perp/${encodeURIComponent(t.coin)}"><b>${t.coin}</b></a>${sidePill(t.side)}</div>
    <div class="sub"><span>${STATUS[t.status]}</span><span>الدخول <span class="num">${f.price(t.entry)}</span></span><span>الوقف <span class="num">${f.price(t.curStop)}</span>${t.t1Done ? ' (على الدخول)' : ''}</span><span>الهدف <span class="num">${f.price(t.target)}</span></span><span>${f.ago(t.createdAt)}</span></div>
    <div class="end"><span class="fine">${strategyById(t.strategy)?.name || t.strategy}</span></div>
  </li>`;
}

function closedRow(t) {
  const done = t.status === 'closed';
  return html`<li class="row compact">
    <div class="name"><b>${t.coin}</b><small>${f.SIDE_AR[t.side]}</small></div>
    <div class="sub"><span>${f.day(t.exitAt || t.createdAt)}</span><span>${done ? REASON[t.reason] || t.reason : STATUS[t.status]}</span>${done ? html`<span>الخروج <span class="num">${f.price(t.exitPx)}</span></span>` : ''}<span class="fine">${strategyById(t.strategy)?.name || t.strategy} · ${tfLabel(t.tf)}</span></div>
    <div class="end">${done ? html`<span class="num ${t.R > 0 ? 'long-t' : 'short-t'}">${f.r(t.R)}</span>${Number.isFinite(t.pnlUsd) ? html`<small class="num">${f.money(t.pnlUsd)}</small>` : ''}` : html`<span class="muted">—</span>`}</div>
  </li>`;
}

export function render() {
  advance();
  const list = paperList();
  const s = paperStats(list);
  const active = list.filter((t) => t.status === 'open' || t.status === 'pending');
  const done = list.filter((t) => t.status !== 'open' && t.status !== 'pending').sort((a, b) => (b.exitAt || b.createdAt) - (a.exitAt || a.createdAt));
  const a = s.all;
  return html`
    <h1>التداول التجريبي</h1>
    <p class="fine">كل إشارة صالحة (متوسطة أو قوية) بتنسجل هون كصفقة وهمية وبتمشي على شموع 5 دقائق حقيقية بنفس قواعد التطبيق: الأمر المحدد بينتظر ${PAPER.pendingBars} شموع، الوقف قبل الهدف إذا لمسهما بنفس الشمعة، الوقف ينتقل للدخول بعد الهدف الأول، والخروج عند الهدف الرئيسي أو بعد ${PAPER.maxBars} شمعة. الرسوم محسوبة على الدخول والخروج.</p>
    <div class="field check"><label><input type="checkbox" data-change="paper-auto" ${db.settings.paperAuto ? 'checked' : ''}> سجّل كل إشارة صالحة تلقائياً</label></div>
    ${a.n ? html`<div class="meter">
      <div><span>صفقات مغلقة</span><b class="num">${a.n}</b></div>
      <div><span>نسبة الربح</span><b class="num">${Math.round(a.winRate)}%</b></div>
      <div><span>المجموع</span><b class="num ${a.totalR >= 0 ? 'long-t' : 'short-t'}">${f.r(a.totalR, 1)}</b></div>
      <div><span>للصفقة</span><b class="num">${f.r(a.expectancyR)}</b></div>
      <div><span>أقصى تراجع</span><b class="num">${a.maxDrawdownR.toFixed(1)}R</b></div>
      <div><span>بالدولار</span><b class="num ${s.usd >= 0 ? 'long-t' : 'short-t'}">${f.money(s.usd)}</b></div>
    </div>
    ${verdictNote(s)}
    ${a.n >= 2 ? html`<div class="chart-box"><div class="chart small" id="paper-eq" role="img" aria-label="منحنى نتائج التداول التجريبي بالـ R"></div></div>` : ''}` : html`<div class="note calm">ما في صفقات تجريبية مغلقة بعد. أول ما يطلع إشارة صالحة رح تنسجل هون، أو اضغط «تتبّع تجريبياً» من صفحة أي عملة.</div>`}

    <h2>الشغّالة الآن (${active.length})</h2>
    <div class="btn-row"><button class="btn" data-act="paper-advance">${busy ? 'جاري التحديث…' : 'حدّث الآن'}</button></div>
    ${active.length ? html`<ul class="rows">${active.map(activeRow)}</ul>` : html`<p class="muted">ما في صفقات تجريبية مفتوحة.</p>`}

    ${boardSection()}

    ${done.length ? html`<h2>المنتهية</h2><ul class="rows">${done.slice(0, 30).map(closedRow)}</ul>
    <p class="fine">«السعر راح بدون دخول» و«ما تعبّى الأمر» مش خسارة: الأمر المحدد ما انلمس. ${s.notFilled ? `صار هيك ${s.notFilled} مرات.` : ''}</p>` : ''}
    ${list.length ? html`<div class="btn-row"><button class="btn danger" data-act="paper-clear">امسح السجل التجريبي</button></div>` : ''}
    ${disclaimer()}`;
}

export function mount() {
  unmount();
  const el = document.getElementById('paper-eq');
  const curve = paperStats(paperList()).curve;
  if (el && curve.length >= 2 && globalThis.LightweightCharts) charts.push(equityChart(el, curve));
}

export function unmount() {
  for (const c of charts) c.destroy();
  charts = [];
}

export const changes = {
  'paper-auto': (el) => { setSettings({ paperAuto: el.checked }); toast(el.checked ? 'التسجيل التلقائي شغّال' : 'وقّفنا التسجيل التلقائي', 'ok'); },
};

export const actions = {
  'paper-advance': () => { advance(true); rerender(); },
  'strat-ov': (el) => {
    const ov = { ...(db.settings.strategyOverride || {}) };
    if (el.dataset.v) ov[el.dataset.id] = el.dataset.v;
    else delete ov[el.dataset.id];
    setSettings({ strategyOverride: ov });
    toast('تم. بيتطبق من الفحص الجاي.', 'ok');
    rerender();
  },
  'paper-clear': () => {
    if (!globalThis.confirm || globalThis.confirm('أكيد بدك تمسح كل الصفقات التجريبية؟')) { clearPaper(); rerender(); }
  },
};
