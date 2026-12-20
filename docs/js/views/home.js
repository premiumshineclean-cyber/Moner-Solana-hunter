import { html } from '../ui/dom.js';
import * as f from '../ui/format.js';
import { state } from '../state.js';
import { db } from '../store.js';
import { perpTicket, memeRow, progressLine, disclaimer, trendWord } from '../ui/parts.js';
import { tfLabel } from '../ta/strategies.js';
import { radar } from '../radarRuntime.js';

function radarCard() {
  if (!db.settings.radarLive) return '';
  const n = radar.count('promising');
  return html`<a class="radar-card" href="#/radar">
    <b>رادار الإطلاقات</b>
    <span>${n ? `${n} إطلاق واعد الآن` : 'ما في إطلاق واعد هلق'} · <span class="num">${radar.hourCount()}</span> عملة جديدة بآخر ساعة</span>
  </a>`;
}

const FNG_AR = { 'Extreme Fear': 'خوف شديد', Fear: 'خوف', Neutral: 'محايد', Greed: 'طمع', 'Extreme Greed': 'طمع شديد' };

function briefing() {
  const btc = state.perps?.results?.find((r) => r.coin === 'BTC' && !r.error);
  const parts = [];
  if (btc) {
    const t = btc.trend;
    parts.push(`بيتكوين ${trendWord(t.mid)} على فريم ${tfLabel(t.midTf)} و${trendWord(t.high)} على ${tfLabel(t.highTf)}.`);
  }
  if (state.fng) parts.push(`مزاج السوق: ${FNG_AR[state.fng.label] || state.fng.label} (${state.fng.value}).`);
  const valid = (state.perps?.results || []).filter((r) => r.signal?.status === 'valid' && r.plan);
  const okMemes = (state.memes?.rows || []).filter((r) => r.screen && r.screen.level !== 'avoid');
  if (state.perps) parts.push(valid.length ? (valid.length === 1 ? 'عندك إشارة رافعة واحدة صالحة الآن.' : `إشارات الرافعة الصالحة الآن: ${valid.length}.`) : 'لا توجد إشارة رافعة صالحة الآن، والانتظار قرار.');
  if (state.memes) parts.push(okMemes.length ? `${okMemes.length} من عملات الميم لم تفشل في الفحص الأمني.` : 'كل عملات الميم المفحوصة فشلت أو بلا بيانات كافية.');
  return parts.join(' ');
}

export function render() {
  const busy = state.perpsBusy || state.memesBusy;
  const results = state.perps?.results || [];
  const tickets = results.filter((r) => r.signal && r.plan && r.signal.status === 'valid').slice(0, 3);
  const memes = (state.memes?.rows || []).filter((r) => r.screen?.level !== 'avoid').slice(0, 4);
  const at = Math.max(state.perps?.at || 0, state.memes?.at || 0);
  const pos = state.positions?.positions || [];
  const first = !state.perps && !state.memes;
  return html`
    <h1 class="sr-only">الرئيسية</h1>
    ${first && !busy ? html`
      <div class="empty">
        <p class="brief">مرحباً. أول فحص يجلب أسواق Phantom Perps وعملات الميم الجديدة ويختبر كل استراتيجية على تاريخ كل سوق.</p>
        <button class="btn primary" data-act="refresh">ابدأ أول فحص</button>
      </div>` : html`
      <p class="brief">${briefing() || 'جاري تجهيز ملخص السوق…'}</p>
      <div class="brief-meta">
        <span>${at ? `آخر فحص ${f.ago(at)}` : 'لم يكتمل فحص بعد'}</span>
        ${db.settings.monitorOn ? html`<span>المراقبة شغّالة</span>` : ''}
      </div>`}
    ${busy ? progressLine(state.progress) : ''}
    ${radarCard()}

    ${pos.length ? html`
      <h2>مراكزك المفتوحة</h2>
      <p class="fine"><a href="#/positions">نصيحة لكل مركز: الوقف، التصفية، ومتى تحمي الربح ‹</a></p>
      <ul class="rows">${pos.map((p) => {
        const mark = results.find((r) => r.coin === p.coin)?.price;
        const dist = Number.isFinite(mark) && p.liquidationPx > 0 ? (Math.abs(mark - p.liquidationPx) / mark) * 100 : null;
        return html`<li class="row compact">
          <div class="name"><b>${p.coin}</b><span class="side ${p.side}">${f.SIDE_AR[p.side]}</span></div>
          <div class="sub"><span>رافعة <span class="num">${f.lev(p.leverage)}</span></span><span>التصفية <span class="num">${f.price(p.liquidationPx)}</span></span>${dist !== null ? html`<span class="${dist < db.settings.liqAlertPct ? 'short-t' : ''}">تبعد <span class="num">${dist.toFixed(2)}%</span></span>` : ''}</div>
          <div class="end"><span class="num ${p.unrealizedPnl >= 0 ? 'long-t' : 'short-t'}">${f.money(p.unrealizedPnl)}</span></div>
        </li>`;
      })}</ul>` : ''}

    ${tickets.length ? html`<h2>أفضل صفقات الرافعة الآن</h2>${tickets.map((r) => perpTicket(r))}` : ''}
    ${state.perps && !tickets.length ? html`<h2>صفقات الرافعة</h2><p class="muted">لا توجد إشارة صالحة الآن على ${f.count(results.length, f.MARKETS)}. الإشارة تظهر فقط إذا كانت الاستراتيجية رابحة تاريخياً على نفس السوق.</p><a class="btn" href="#/perps">شوف كل الأسواق</a>` : ''}

    ${memes.length ? html`
      <h2>عملات ميم تستاهل نظرة</h2>
      <ul class="rows">${memes.map((r) => html`<li>${memeRow(r)}</li>`)}</ul>
      <div class="btn-row"><a class="btn" href="#/memes">كل عملات الميم</a></div>` : ''}

    ${db.watch.length ? html`<h2>تحت المراقبة</h2><p class="muted">${db.watch.length} ${db.watch.length === 1 ? 'خطة' : 'خطط'} تراقبها. <a href="#/alerts">افتح التنبيهات</a></p>` : ''}
    ${disclaimer()}`;
}
