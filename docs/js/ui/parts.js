// Shared pieces: the trade ticket, meme rows, verdict badges, icons.
import { html, raw, safeUrl } from './dom.js';
import * as f from './format.js';
import { strategyById, tfLabel } from '../ta/strategies.js';
import { crowdFit, btcAgainst } from '../engines/context.js';
import { scorePill } from './judge.js';

export const ICON = {
  up: raw('<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M6 2 11 10H1z" fill="currentColor"/></svg>'),
  down: raw('<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M6 10 1 2h10z" fill="currentColor"/></svg>'),
};

export const sidePill = (side) => html`<span class="side ${side}">${side === 'long' ? ICON.up : ICON.down}${f.SIDE_AR[side]}</span>`;
export const stamp = (q) => (q ? html`<span class="stamp ${q}" title="جودة الاختبار التاريخي">${f.QUALITY_AR[q]}</span>` : '');
export const verdict = (screen) => (screen ? html`<span class="verdict ${screen.level}">${verdictShort(screen.level)}</span>` : html`<span class="verdict incomplete">لم تُفحص</span>`);

export function verdictShort(level) {
  return { passed: 'اجتازت الفحص', caution: 'بحذر', incomplete: 'ناقصة', avoid: 'تجنّبها' }[level] || 'لم تُفحص';
}

export const trendWord = (v) => f.TREND_AR[v] ?? 'محايد';

// How much the edge can be trusted: the t-statistic of the R results.
export const confidenceWord = (t) => (!Number.isFinite(t) ? 'غير معروف' : t >= 3 ? 'قوي جداً' : t >= 2 ? 'قوي' : t >= 1 ? 'متوسط' : 'ضعيف');

export function evidenceLine(e) {
  if (!e || !e.all?.n) return 'لا توجد صفقات كافية في الاختبار التاريخي';
  const a = e.all;
  const out = [`اختبار تاريخي على هذا السوق: ${f.count(a.n, f.TRADES)}، نسبة الربح ${Math.round(a.winRate)}%، متوسط ${f.r(a.expectancyR)} للصفقة بعد رسوم Phantom، والثبات الإحصائي ${confidenceWord(a.tStat)}`];
  if (e.pooled?.n) out.push(`على كل الأسواق: ${f.count(e.pooled.n, f.TRADES)} بمتوسط ${f.r(e.pooled.expectancyR)}`);
  if (e.btcFiltered) out.push('صفقاتها عكس اتجاه البيتكوين مستبعدة لأنها خسرت تاريخياً');
  return out.join('. ');
}

// Signals that move together are one bet: say which one to keep.
export function clusterNote(res) {
  const c = res?.cluster;
  if (!c || !Array.isArray(c.members) || c.members.length < 2) return '';
  const others = c.members.filter((x) => x !== res.coin).join('، ');
  return html`<p class="crowd-note">نفس رهان ${others}: حركتهم متشابهة جداً، فخذ وحدة بس. ${c.pick === res.coin ? 'هاي الأقوى بينهم.' : `الأقوى بينهم ${c.pick}.`}</p>`;
}

// One perp plan as a ticket. `pick` is the same trade as the hunt ranked it.
export function perpTicket(res, { link = true, pick = null } = {}) {
  const s = res.signal;
  const p = res.plan;
  const strat = strategyById(s.strategy);
  const e = res.evals?.[s.strategy];
  const inner = html`
    <div class="ticket-head">
      <div class="ticket-coin"><b>${res.coin}</b>${sidePill(s.side)}</div>
      <div class="ticket-marks">${stamp(res.quality)}${pick ? scorePill(pick) : ''}</div>
      <div class="ticket-meta">
        <span>${strat?.name || s.strategy}</span>
        <span>فريم ${tfLabel(res.tf)}</span>
        <span>${f.ago(s.time + tfMs(res.tf))}</span>
        <span class="status ${s.status}">${f.STATUS_AR[s.status]}</span>
      </div>
    </div>
    <div class="perf" aria-hidden="true"></div>
    <div class="ticket-body">
      ${p ? html`
      <dl class="levels">
        <dt>الدخول</dt><dd><span class="num">${f.price(p.limitEntry ?? p.entry)}</span></dd><span class="delta">${p.limitEntry ? 'أمر محدد' : 'السعر الحالي'}</span>
        <dt>الوقف</dt><dd><span class="num short-t">${f.price(p.stop)}</span></dd><span class="delta num">${f.pct(p.stopPct * (p.side === 'long' ? -1 : 1), 2)}</span>
      </dl>
      <div class="targets">
        ${p.targets.map((t, k) => html`<div><span>هدف ${k + 1}</span><b class="num">${f.price(t)}</b></div>`)}
      </div>
      <div class="lev-line">
        <span>رافعة آمنة حتى <b class="num">${f.lev(p.safeLeverage)}</b></span>
        <span>التصفية على <b class="num">${f.lev(Math.round(p.leverage))}</b>: <b class="num">${f.price(p.liq)}</b> <span class="muted num">(${f.pct(p.liqPct * (p.side === 'long' ? -1 : 1), 2)})</span></span>
      </div>` : html`<p class="muted">السعر تحرك بعيداً عن الإشارة، الخطة غير صالحة الآن.</p>`}
      <div class="evidence">${evidenceLine(e)}</div>
      ${crowdLine(s.side, res.crowd)}
      ${btcAgainst(s.side, res.btc) ? html`<p class="crowd-note">البيتكوين ${res.btc.high === 1 ? 'صاعد' : 'هابط'} على فريم ${tfLabel(res.btc.highTf)}: الصفقة عكس اتجاه السوق الكبير، فخفّف الحجم.</p>` : ''}
      ${clusterNote(res)}
    </div>`;
  return link ? html`<a class="ticket" href="#/perp/${encodeURIComponent(res.coin)}">${inner}</a>` : html`<div class="ticket">${inner}</div>`;
}

// One line on how the signal sits against crowded funding, or nothing.
export function crowdLine(side, crowd) {
  const fit = crowdFit(side, crowd);
  if (!fit) return '';
  const apr = Math.abs(crowd.apr).toFixed(0);
  if (fit === 'against') return html`<p class="crowd-note good">الصفقة عكس الجهة المزدحمة: بتقبض تمويل حوالي <span class="num">${apr}%</span> سنوياً.</p>`;
  return html`<p class="crowd-note">جهة ${side === 'long' ? 'الشراء' : 'البيع'} مزدحمة: التمويل <span class="num">${apr}%</span> سنوياً${crowd.confirmed ? ' وعلى Binance وBybit كمان' : ''}. بتدفع تمويل، والخروج ممكن يكون زحمة.</p>`;
}

const TF_MS = { '5m': 3e5, '15m': 9e5, '30m': 18e5, '1h': 36e5, '4h': 144e5 };
const tfMs = (tf) => TF_MS[tf] || 36e5;

export function coinRow(res) {
  const t = res.trend || {};
  return html`
    <a class="row compact" href="#/perp/${encodeURIComponent(res.coin)}">
      <div class="name"><b>${res.coin}</b><small>حتى ${res.market?.maxLeverage ?? '—'}×</small></div>
      <div class="sub">
        <span>فريم ${tfLabel(t.midTf)}: ${trendWord(t.mid)}</span>
        <span>${tfLabel(t.highTf)}: ${trendWord(t.high)}</span>
      </div>
      <div class="end"><span class="num">${f.price(res.price)}</span><span class="num ${res.change24h >= 0 ? 'long-t' : 'short-t'}">${f.pct(res.change24h)}</span></div>
    </a>`;
}

function logo(r) {
  const url = safeUrl(r.image);
  if (url !== '#' && url.startsWith('https://')) return html`<img class="logo" src="${url}" alt="" loading="lazy" referrerpolicy="no-referrer" width="44" height="44">`;
  return html`<span class="logo" aria-hidden="true">${String(r.symbol || '?').slice(0, 2)}</span>`;
}

export function memeRow(r) {
  const stage = r.plan?.stage;
  const stageShort = {
    chasing: 'تطير الآن', wait: 'انتظر التصحيح', zone: 'منطقة دخول', zoneQuiet: 'منطقة دخول بلا حجم', deep: 'تحت المنطقة', broken: 'هيكل مكسور', avoid: 'تجنّب', unknown: 'افتح الشارت',
  }[stage];
  return html`
    <a class="row" href="#/meme/${encodeURIComponent(r.mint)}">
      ${logo(r)}
      <div class="name"><b>${r.symbol}</b><small>${r.name}</small></div>
      <div class="sub">${verdict(r.screen)}${stageShort ? html`<span>${stageShort}</span>` : ''}<span class="num">${f.usd(r.mcap)}</span></div>
      <div class="end">
        ${r.judge ? scorePill(r.judge) : html`<span class="score num" title="درجة الزخم والجودة">${r.rank ?? r.score ?? '—'}</span>`}
        <span class="num ${r.chg?.h1 >= 0 ? 'long-t' : 'short-t'}">${f.pct(r.chg?.h1, 0)}</span>
      </div>
    </a>`;
}

// A safety screen's verdict and reasons: the launch page shows it when the
// on-chain check could not measure a launch.
export function screenDetails(sc) {
  const list = (title, xs, cls) => (xs?.length ? html`<h3>${title}</h3><ul class="list-flags ${cls}">${xs.map((x) => html`<li>${x}</li>`)}</ul>` : '');
  return html`
    <p>${verdict(sc)} <b>${sc.ar?.verdict || ''}</b></p>
    ${list('علامات خطر', sc.ar?.hard_red_flags, 'flag-fail')}
    ${list('تحذيرات', sc.ar?.warnings, 'flag-warn')}
    ${list('حقول أساسية مجهولة', sc.ar?.unknown_required, '')}
    <p class="fine">من RugCheck وtrench.bot، نفس فحص قسم الميم. فُحص ${f.ago(sc.checkedAt)}.</p>`;
}

export function progressLine(text) {
  return html`<div class="progress" role="status"><span class="spinner" aria-hidden="true"></span><span id="progress-text">${text || 'جاري الفحص…'}</span></div>`;
}

export function errorNote(msg, retryAct) {
  return html`<div class="note danger" role="alert">تعذّر جلب البيانات: ${msg}. ${retryAct ? html`<button class="btn" data-act="${retryAct}">حاول مرة ثانية</button>` : ''}</div>`;
}

export function disclaimer() {
  return html`<p class="fine">أداة تحليل للاستخدام الشخصي، وليست نصيحة مالية. النتائج التاريخية لا تضمن المستقبل، والرافعة العالية قد تصفّي الحساب بحركة صغيرة. جرّب بمبالغ صغيرة أولاً.</p>`;
}

// How to give the watcher its Telegram bot. Only the user can do it: the token
// is theirs, and it goes into the server's variables and nowhere else.
export const botSteps = () => html`<ol class="how">
    <li>على تيليجرام افتح <b>@BotFather</b> وابعتله <span class="num">/newbot</span>، وخد التوكن اللي بيعطيك ياه.</li>
    <li>على Railway: مشروع Moner Solana Hunter ← الخدمة <span class="num">watcher</span> ← <span class="num">Variables</span>.</li>
    <li>ضيف متغيّر اسمه <b class="num">TELEGRAM_BOT_TOKEN</b> وحط التوكن فيه، وبعدها اكبس <span class="num">Deploy</span>.</li>
    <li>ابعت للبوت أي رسالة: أول محادثة خاصة بتصير صاحبته، وما بيرد على غيرها.</li>
  </ol>
  <p class="fine">لا تبعت التوكن لحدا ولا تكتبه بأي محادثة. استعمل بوت جديد لهالسيرفر، لأن برنامجين بنفس البوت بيتعارضوا.</p>`;
