// The watcher on Railway, seen from the phone: is it up, what did its paper
// trades win and lose while nobody looked, and how far its self-learning got.
import { html } from '../ui/dom.js';
import * as f from '../ui/format.js';
import { server, serverUrl, loadServer, watchServer } from '../data/server.js';
import { strategyById } from '../ta/strategies.js';
import { disclaimer } from '../ui/parts.js';

const REASON_AR = { trail: 'وقف متحرك', stop: 'وقف الخسارة', time: 'انتهى الوقت', tp: 'الهدف', sl: 'الوقف', be: 'سعر الدخول' };
const pct = (x, n = 1) => (n > 0 && Number.isFinite(x) ? `${Math.round(x)}%` : '—');

export function spark(points, { w = 320, h = 64 } = {}) {
  if (!points || points.length < 2) return '';
  const vs = points.map((p) => Number(p.v) || 0);
  const lo = Math.min(0, ...vs);
  const hi = Math.max(0, ...vs);
  const span = hi - lo || 1;
  const x = (i) => (i / (points.length - 1)) * w;
  const y = (v) => h - ((v - lo) / span) * h;
  const line = vs.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const end = vs[vs.length - 1];
  return html`<svg class="spark ${end >= 0 ? 'up' : 'down'}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="المنحنى: من ${vs[0].toFixed(1)} إلى ${end.toFixed(1)}">
    <line x1="0" x2="${w}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}" class="spark-zero"></line>
    <polyline points="${line}"></polyline>
  </svg>`;
}

const tile = (label, value, cls = '') => html`<div class="tile ${cls}"><span>${label}</span><b class="num">${value}</b></div>`;

function perpSection(pp) {
  const s = pp.stats;
  return html`
    <h2>صفقات الرافعة الوهمية</h2>
    <p class="fine">كل إشارة صالحة (متوسطة أو قوية) بتنفتح صفقة وهمية على السيرفر وبتنقاس على شموع 5 دقايق، بالرسوم.</p>
    <div class="tiles">
      ${tile('مسكّرة', s.n)}
      ${tile('نسبة الربح', pct(s.winRate, s.n))}
      ${tile('المجموع', f.r(s.totalR || 0), (s.totalR || 0) >= 0 ? 'up' : 'down')}
      ${tile('أسوأ هبوط', f.r(-(s.maxDrawdownR || 0)), 'down')}
    </div>
    ${spark(pp.equity)}
    ${pp.open.length ? html`<h3>مفتوحة هلق</h3><ul class="rows">${pp.open.map((t) => html`<li class="row compact">
      <div class="name"><b>${t.coin}</b><span class="side ${t.side}">${f.SIDE_AR[t.side]}</span></div>
      <div class="sub"><span>${strategyById(t.strategy)?.name || t.strategy}</span><span>دخول <span class="num">${f.price(t.entry)}</span></span><span>وقف <span class="num">${f.price(t.stop)}</span></span></div>
      <div class="end muted">${t.status === 'pending' ? 'بانتظار التنفيذ' : 'مفتوحة'}</div>
    </li>`)}</ul>` : ''}
    ${pp.recent.length ? html`<h3>آخر النتائج</h3><ul class="rows">${pp.recent.slice(0, 20).map((t) => html`<li class="row compact ${t.R > 0 ? 'win' : t.R < 0 ? 'loss' : ''}">
      <div class="name"><b>${t.coin}</b><span class="side ${t.side}">${f.SIDE_AR[t.side]}</span></div>
      <div class="sub"><span>${strategyById(t.strategy)?.name || t.strategy}</span><span>${REASON_AR[t.reason] || (t.status === 'closed' ? 'مسكّرة' : 'ما تنفّذت')}</span>${t.exitAt ? html`<span>${f.ago(t.exitAt)}</span>` : ''}</div>
      <div class="end num ${t.R > 0 ? 'long-t' : t.R < 0 ? 'short-t' : 'muted'}">${Number.isFinite(t.R) ? f.r(t.R) : '—'}</div>
    </li>`)}</ul>` : ''}
    ${pp.board.some((b) => b.n) ? html`<h3>كل استراتيجية على الورق</h3><div class="tbl-wrap"><table class="tbl">
      <thead><tr><th>الاستراتيجية</th><th class="num">صفقات</th><th class="num">ربح</th><th class="num">لكل صفقة</th><th>الحالة</th></tr></thead>
      <tbody>${pp.board.filter((b) => b.n).map((b) => html`<tr><td>${b.name}</td><td class="num">${b.n}</td><td class="num">${pct(b.winRate, b.n)}</td><td class="num ${b.expectancyR >= 0 ? 'long-t' : 'short-t'}">${f.r(b.expectancyR || 0)}</td><td>${b.status === 'paused' ? 'موقوفة' : b.status === 'off' ? 'مطفية' : 'شغّالة'}</td></tr>`)}</tbody>
    </table></div>` : ''}`;
}

function spotSection(sp) {
  const L = sp.stats.byKind.launch;
  const M = sp.stats.byKind.meme;
  const row = (t) => {
    const live = t.status === 'open' ? ((t.last / t.entry - 1) * 100) : t.pnlPct;
    return html`<li class="row compact ${t.status === 'closed' ? (t.pnlPct > 0 ? 'win' : 'loss') : ''}">
      <div class="name"><b>${t.symbol || t.mint.slice(0, 6)}</b><small>${t.kind === 'launch' ? 'إطلاق' : 'ميم'}${t.half ? ' · وصل 2x' : ''}</small></div>
      <div class="sub"><span>دخول <span class="num">${f.price(t.entry)}</span></span>${t.status === 'closed' ? html`<span>${REASON_AR[t.exitReason] || t.exitReason}</span><span>${f.ago(t.exitAt)}</span>` : html`<span>هلق <span class="num">${f.price(t.last)}</span></span><span>${f.ago(t.at)}</span>`}</div>
      <div class="end num ${live > 0 ? 'long-t' : live < 0 ? 'short-t' : 'muted'}">${Number.isFinite(live) ? f.pct(live) : '—'}</div>
    </li>`;
  };
  return html`
    <h2>صفقات الميم والإطلاقات الوهمية</h2>
    <p class="fine">السيرفر بيشتري وهمياً كل إطلاق نظيف بيختاره وكل ميم بمنطقة الدخول: نص الكمية عند 2x، الوقف لسعر الدخول، وقف متحرك 40% تحت القمة، وتكاليف 3%.</p>
    <div class="tiles">
      ${tile('إطلاقات مسكّرة', L.n)}
      ${tile('ربحت', pct(L.winRate, L.n))}
      ${tile('وصلت 2x', L.hit2x)}
      ${tile('المتوسط', Number.isFinite(L.avgPct) ? f.pct(L.avgPct) : '—', (L.avgPct || 0) >= 0 ? 'up' : 'down')}
    </div>
    <div class="tiles">
      ${tile('ميمز مسكّرة', M.n)}
      ${tile('ربحت', pct(M.winRate, M.n))}
      ${tile('وصلت 2x', M.hit2x)}
      ${tile('المتوسط', Number.isFinite(M.avgPct) ? f.pct(M.avgPct) : '—', (M.avgPct || 0) >= 0 ? 'up' : 'down')}
    </div>
    ${spark(sp.equity)}
    ${sp.open.length ? html`<h3>مفتوحة هلق (${sp.open.length})</h3><ul class="rows">${sp.open.slice(0, 20).map(row)}</ul>` : ''}
    ${sp.closed.length ? html`<h3>نجحت أو خسرت</h3><ul class="rows">${sp.closed.slice(0, 30).map(row)}</ul>` : ''}`;
}

function learnSection(l) {
  if (!l) return '';
  const done = Math.min(100, (l.labelled / (l.needN || 3000)) * 100);
  const feat = (r) => html`<li><span>${r.label}</span><b class="num ${r.lift >= 1 ? 'long-t' : 'short-t'}">${r.lift.toFixed(2)}×</b><small class="num">${r.n}</small></li>`;
  return html`
    <h2>التعلّم الذاتي</h2>
    <p class="fine">كل إطلاق بيشوفه السيرفر من أول دقيقة بيتسجّل بصفاته، وبعد 24 ساعة بيعرف إذا تخرّج من pump.fun أو لا. من هالسجل بيتعلّم شو بيميّز الإطلاقات الناجحة، وبيعدّل تقييم الرادار ±12 نقطة بس بعد ما يجمع كفاية.</p>
    <div class="learn-bar" role="img" aria-label="التقدّم ${Math.round(done)}%"><div style="inline-size:${done.toFixed(1)}%"></div></div>
    <p><span class="num">${l.labelled}</span> إطلاق مصنّف (<span class="num">${l.graduated}</span> تخرّجت، المعدّل <span class="num">${l.baseRatePct.toFixed(2)}%</span>) · <span class="num">${l.pending}</span> بانتظار نتيجتها · ${l.ready ? html`<b class="long-t">شغّال ويعدّل التقييم</b>` : html`بيشتغل بعد <span class="num">${l.needN}</span> إطلاق و<span class="num">${l.needPos}</span> تخرّج`}</p>
    ${l.best?.length ? html`<h3>صفات بتزيد فرصة التخرّج</h3><ul class="lift-list">${l.best.map(feat)}</ul>` : ''}
    ${l.worst?.length ? html`<h3>صفات بتقلّلها</h3><ul class="lift-list">${l.worst.map(feat)}</ul>` : ''}`;
}

export function render() {
  const s = server.snap;
  if (!serverUrl()) {
    return html`<h1>السيرفر 24/7</h1>
      <div class="empty"><p>السيرفر مش مربوط بالتطبيق. ضيف عنوانه بالإعدادات (بيبدأ بـ https://).</p><a class="btn primary" href="#/settings">افتح الإعدادات</a></div>`;
  }
  if (!s) {
    return html`<h1>السيرفر 24/7</h1>
      <div class="empty"><p>${server.busy ? 'عم يتصل بالسيرفر…' : `ما قدرنا نوصل للسيرفر${server.error ? `: ${server.error}` : ''}.`}</p>
      <button class="btn" data-act="server-retry">جرّب كمان مرة</button></div>`;
  }
  const up = s.server?.startedAt ? f.duration(Date.now() - s.server.startedAt) : '';
  return html`
    <h1>السيرفر 24/7 <span class="h-sub">${server.error ? 'آخر رد قديم' : `محدّث ${f.ago(server.at)}`}</span></h1>
    <p class="brief"><span class="dot-ok" aria-hidden="true"></span>شغّال من ${up}${s.server?.version ? html` · نسخة <span class="num">${s.server.version.slice(0, 7)}</span>` : ''}${s.radar ? html` · الرادار <span class="num">${s.radar.hour}</span> إطلاق بآخر ساعة` : ''}${s.scans?.at ? ` · آخر مسح ${f.ago(s.scans.at)}` : ''}</p>
    ${s.server?.persistent ? '' : html`<p class="note">⚠️ السيرفر بلا قرص ثابت: التعلّم والصفقات الوهمية بيضيعوا مع كل نشر جديد.</p>`}
    ${s.paper?.perps ? perpSection(s.paper.perps) : ''}
    ${s.paper?.spot ? spotSection(s.paper.spot) : ''}
    ${learnSection(s.learn)}
    <p class="fine">الصفقات هون وهمية بالكامل للتعلّم والقياس. السيرفر ما بيملك محفظة وما بينفّذ ولا صفقة.</p>
    ${disclaimer()}`;
}

export const actions = { 'server-retry': () => loadServer({ maxAgeMs: 0 }) };
export function mount() { watchServer(true); }
export function unmount() { watchServer(false); }
