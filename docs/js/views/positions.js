// "مراكزي": open Phantom Perps positions with rule-based guidance, and the
// user's real results rebuilt from Hyperliquid fills. Read-only: nothing here
// signs or sends an order.
import { html } from '../ui/dom.js';
import * as f from '../ui/format.js';
import { db } from '../store.js';
import { state, loadPositions, perpSettings } from '../state.js';
import { markets, openOrders, userFills } from '../data/hyperliquid.js';
import { analyzeMarket, loadCandles } from '../engines/perps.js';
import { advise, roundTrips, tradeStats, lessons, periodResult, lossLimitHit } from '../engines/positions.js';
import { strategyById, tfLabel } from '../ta/strategies.js';
import { sidePill, progressLine, errorNote, disclaimer, trendWord } from '../ui/parts.js';
import { rerender, currentHash } from '../ui/bus.js';

const EVM_RE = /^0x[0-9a-fA-F]{40}$/;
const STALE_MS = 60_000;
let pv = { addr: null, at: 0, loading: false, error: null, rows: [], trips: [], stats: null, fillsFailed: false };

export const LEVEL_AR = { danger: 'خطر — تصرّف الآن', exit: 'الشروط تدعم الخروج', protect: 'احمِ الربح', watch: 'راقب عن قرب', hold: 'ضمن الخطة' };

async function load() {
  const addr = db.settings.evmAddress;
  pv = { ...pv, addr, loading: true, error: null };
  try {
    await loadPositions();
    const acct = state.positions;
    if (!acct) throw new Error(state.positionsError || 'تعذّرت قراءة حساب Perps');
    const [orders, fills, mk] = await Promise.all([openOrders(addr), userFills(addr).catch(() => null), markets()]);
    const s = perpSettings();
    const rows = [];
    for (const p of acct.positions) {
      const m = mk.find((x) => x.coin === p.coin) || null;
      let analysis = null;
      let candles = null;
      if (m) {
        try {
          const c = await loadCandles(p.coin, s.tf, s.bars);
          candles = c.candles;
          analysis = analyzeMarket(m, c.candles, s, c.live);
          if (analysis.error) analysis = null;
        } catch { /* the advice still works from the account data alone */ }
      }
      rows.push({ p, m, analysis, a: advise({ position: p, markPx: m?.markPx, orders, analysis, candles, funding: m?.funding }) });
    }
    const order = ['danger', 'exit', 'protect', 'watch', 'hold'];
    rows.sort((x, y) => order.indexOf(x.a.level) - order.indexOf(y.a.level));
    const rt = fills ? roundTrips(fills) : null;
    pv = { addr, at: Date.now(), loading: false, error: null, rows, account: acct, trips: rt ? rt.closed : [], stats: rt ? tradeStats(rt.closed) : null, fillsFailed: !fills };
  } catch (e) {
    pv = { ...pv, at: Date.now(), loading: false, error: e.message || 'خطأ غير معروف' };
  }
  if (currentHash() === '#/positions') rerender();
}

function itemText(it, a) {
  switch (it.code) {
    case 'liq-passed': return `السعر (${f.price(a.mark)}) وصل لسعر التصفية المسجّل ${f.price(a.liq)} أو تجاوزه. ممكن المركز تصفّى أو البيانات متأخرة: افتح Phantom وتأكد فوراً.`;
    case 'no-stop':
      if (it.floor === 'breakeven') return `ما في وقف خسارة على هالمركز، وأنت رابح أكتر من 1R. ضع وقف على سعر الدخول ${f.price(it.px)} لتصير الصفقة بلا خسارة.`;
      if (it.floor === 'lock-1r') return `ما في وقف خسارة على هالمركز، وأنت رابح أكتر من 2R. ضع وقف عند ${f.price(it.px)} ليحفظ لك +1R مهما صار.`;
      if (it.capped && Number.isFinite(it.px)) return `ما في وقف خسارة على هالمركز. الوقف الفني (${f.price(it.technical)}) أبعد من التصفية، يعني الرافعة كبيرة على هالحركة: صغّر المركز، أو ضع وقف قبل التصفية عند ${f.price(it.px)}.`;
      if (it.capped) return 'ما في وقف خسارة على هالمركز، والتصفية قريبة لدرجة ما في مكان لوقف قبلها. صغّر المركز أو زِد الهامش.';
      return Number.isFinite(it.px)
        ? `ما في وقف خسارة على هالمركز. ضع وقف عند ${f.price(it.px)}: خلف ${a.side === 'long' ? 'أدنى قاع' : 'أعلى قمة'} لآخر 30 شمعة مع هامش ربع ATR.`
        : 'ما في وقف خسارة على هالمركز. ضع وقف قبل أي شي ثاني.';
    case 'stop-partial': return `الوقف بيغطي ${Math.round(it.coverage * 100)}% بس من حجم المركز، والباقي بلا حماية.`;
    case 'stop-beyond-liq': return 'وقفك أبعد من سعر التصفية، يعني التصفية بتضرب قبله. قرّب الوقف أو خفّض الرافعة.';
    case 'liq-near': return `التصفية على بعد ${it.atr.toFixed(1)} ATR بس (${it.pct.toFixed(2)}%). حركة عادية ممكن تصفّيك: صغّر المركز أو زِد الهامش.`;
    case 'exit-signal': return `إشارة «${strategyById(it.strategy)?.name || it.strategy}» (${f.QUALITY_AR[it.quality]}) عكس مركزك، والاتجاه على فريم ${tfLabel(it.tf)} ضدك كمان. القاعدة: اطلع أو صغّر المركز.`;
    case 'opposite-signal': return `في إشارة ${it.side === 'long' ? 'شراء' : 'بيع'} صالحة عكس مركزك. لا تزيد على المركز وراقبه عن قرب.`;
    case 'against-trend': return `الاتجاه على فريم ${tfLabel(it.tf)} ضد مركزك. لا تزيد عليه.`;
    case 'take-partial': return it.hasStop ? `ربحك ${f.r(it.r, 1)}. القاعدة: سكّر نص المركز وارفع الوقف لـ ${f.price(it.px)} (+1R).` : `ربحك ${f.r(it.r, 1)}. القاعدة: سكّر نص المركز، وحط الوقف اللي فوق.`;
    case 'move-be': return `ربحك تجاوز 1R. انقل الوقف لسعر الدخول ${f.price(it.px)} لتصير الصفقة بلا خسارة.`;
    case 'funding': return `بتدفع تمويل حوالي ${f.money(it.usd8h)} كل 8 ساعات (${Math.round(it.apr)}% سنوياً). الاحتفاظ الطويل بياكل الربح.`;
    default: return '';
  }
}

const phantomLink = (coin) => `https://phantom.app/ul/browse/${encodeURIComponent(`https://app.hyperliquid.xyz/trade/${encodeURIComponent(coin)}`)}?ref=${encodeURIComponent(location.origin + location.pathname)}`;

function signalLine(an) {
  const s = an?.signal;
  if (!s) return 'لا يوجد';
  return `${s.side === 'long' ? 'شراء' : 'بيع'} — ${strategyById(s.strategy)?.name || s.strategy} (${f.STATUS_AR[s.status] || s.status})`;
}

function card({ p, analysis, a }) {
  const t = analysis?.trend;
  const sign = a.side === 'long' ? -1 : 1;
  return html`<article class="ticket">
    <div class="ticket-head">
      <div class="ticket-coin"><b>${p.coin}</b>${sidePill(p.side)}</div>
      <span class="lvl ${a.level}">${LEVEL_AR[a.level]}</span>
      <div class="ticket-meta"><span class="num">${f.lev(p.leverage)}</span><span class="num ${p.unrealizedPnl >= 0 ? 'long-t' : 'short-t'}">${f.money(p.unrealizedPnl)}</span></div>
    </div>
    <div class="ticket-body">
      <ul class="advice">${a.items.length ? a.items.map((it) => html`<li class="${it.level}">${itemText(it, a)}</li>`)
        : html`<li class="hold">المركز ضمن الخطة: في وقف، والتصفية بعيدة، وما في إشارة عكسه. اتركه يشتغل ولا تحرّك الوقف بعكس اتجاهك.</li>`}</ul>
      <dl class="kv">
        <dt>الدخول ← الآن</dt><dd class="num">${f.price(a.entry)} ← ${f.price(a.mark)}</dd>
        <dt>الربح بالـ R</dt><dd>${a.R !== null ? html`<span class="num ${a.R >= 0 ? 'long-t' : 'short-t'}">${f.r(a.R)}</span>` : '—'} ${!a.riskFromStop && a.R !== null ? html`<span class="fine">مقاس على 1.5 ATR</span>` : ''}</dd>
        <dt>وقف الخسارة</dt><dd>${Number.isFinite(a.stopPx) ? html`<span class="num">${f.price(a.stopPx)}</span> <span class="fine">من أوامرك</span>` : html`<span class="short-t">لا يوجد</span>`}${Number.isFinite(a.suggestedStop) ? html` · <span class="fine">المقترح <span class="num">${f.price(a.suggestedStop)}</span></span>` : ''}</dd>
        <dt>جني الأرباح</dt><dd class="num">${a.takeProfits.length ? a.takeProfits.map((x) => f.price(x.px)).join(' / ') : '—'}</dd>
        <dt>التصفية</dt><dd>${a.liq ? html`<span class="num">${f.price(a.liq)}</span> ${a.liqPassed ? html`<span class="short-t">السعر وصلها</span>` : html`<span class="fine num">(${f.pct(a.liqPct * sign, 2)}${a.liqAtr !== null ? `، ${a.liqAtr.toFixed(1)} ATR` : ''})</span>`}` : '—'}</dd>
        <dt>الإشارة الحالية</dt><dd>${signalLine(analysis)}</dd>
        ${t ? html`<dt>الاتجاه</dt><dd>${tfLabel(analysis.tf)}: ${trendWord(t.base)}، ${tfLabel(t.midTf)}: ${trendWord(t.mid)}، ${tfLabel(t.highTf)}: ${trendWord(t.high)}</dd>` : ''}
        <dt>التمويل المدفوع</dt><dd class="num">${f.money(p.fundingPaid)}</dd>
      </dl>
    </div>
    <div class="btn-row">
      <a class="btn" href="#/perp/${encodeURIComponent(p.coin)}">التحليل الكامل</a>
      <a class="btn" href="${phantomLink(p.coin)}" target="_blank" rel="noopener noreferrer">افتح في Phantom</a>
    </div>
  </article>`;
}

function lessonText(l) {
  switch (l.code) {
    case 'fees': return `الرسوم أكلت ${Math.round(l.share * 100)}% من أرباحك. قلّل عدد الصفقات، واستخدم أوامر محددة بدل السوق لما تقدر.`;
    case 'big-losses': return `خسارتك المتوسطة ${l.ratio.toFixed(1)} ضعف ربحك المتوسط. التزم بالوقف ولا توسّعه وقت ما السعر يقرب منه.`;
    case 'worst-coin': return `${l.coin} كلّفتك ${f.money(l.net)}. فكّر توقف تداولها لفترة.`;
    case 'streak': return `أطول سلسلة خسائر عندك ${l.k} صفقات ورا بعض. بعد خسارتين متتاليتين صغّر الحجم أو وقّف لليوم.`;
    case 'side': return `صفقاتك ${l.better === 'long' ? 'الشراء' : 'البيع'} رابحة والعكس خاسر. ركّز على الجهة اللي بتنجح فيها.`;
    default: return '';
  }
}

const startOfToday = () => new Date(new Date().setHours(0, 0, 0, 0)).getTime();

// Today's realised result against the daily loss limit from the settings.
function dayGuard(acct) {
  if (!pv.stats || !acct) return '';
  const today = periodResult(pv.trips, startOfToday());
  if (!today.n) return '';
  const limit = Number(db.settings.dailyLossPct) || 0;
  const lossPct = acct.accountValue > 0 ? (-today.net / acct.accountValue) * 100 : 0;
  if (lossLimitHit(today, acct.accountValue, limit)) {
    return html`<div class="note danger">وصلت حد الخسارة اليومي: خسرت <span class="num">${f.money(today.net)}</span> اليوم (<span class="num">${lossPct.toFixed(1)}%</span> من الحساب، والحد <span class="num">${limit}%</span>). القاعدة: وقّف تداول لليوم. الخسارة ورا الخسارة بتجي من القرارات العصبية، والسوق لساته هون بكرة.</div>`;
  }
  return html`<p class="fine">اليوم: ${f.count(today.n, f.TRADES)} مغلقة، الصافي <span class="num ${today.net >= 0 ? 'long-t' : 'short-t'}">${f.money(today.net)}</span>${limit ? html`، وحد الخسارة اليومي <span class="num">${limit}%</span> من الحساب` : ''}.</p>`;
}

function performance() {
  const s = pv.stats;
  if (pv.fillsFailed) return html`<div class="note">تعذّرت قراءة سجل التنفيذ من Hyperliquid الآن. جرّب التحديث بعد شوي.</div>`;
  if (!s || !s.n) return html`<p class="muted">ما في صفقات مغلقة في آخر 2000 تنفيذ على هالعنوان.</p>`;
  const pf = Number.isFinite(s.profitFactor) ? s.profitFactor.toFixed(2) : '∞';
  const ls = lessons(s);
  return html`
    <div class="meter">
      <div><span>صفقات مغلقة</span><b class="num">${s.n}</b></div>
      <div><span>نسبة الربح</span><b class="num">${Math.round(s.winRate)}%</b></div>
      <div><span>الصافي بعد الرسوم</span><b class="num ${s.net >= 0 ? 'long-t' : 'short-t'}">${f.money(s.net)}</b></div>
    </div>
    <dl class="kv panel">
      <dt>آخر 7 أيام</dt><dd class="num ${s.net7d >= 0 ? 'long-t' : 'short-t'}">${f.money(s.net7d)}</dd>
      <dt>آخر 30 يوم</dt><dd class="num ${s.net30d >= 0 ? 'long-t' : 'short-t'}">${f.money(s.net30d)}</dd>
      <dt>الرسوم المدفوعة</dt><dd class="num">${f.money(s.fees)}</dd>
      <dt>متوسط الربح / الخسارة</dt><dd class="num">${f.money(s.avgWin)} / ${f.money(-s.avgLoss)}</dd>
      <dt>عامل الربح</dt><dd class="num">${pf}</dd>
      <dt>أفضل / أسوأ صفقة</dt><dd class="num">${f.money(s.best)} / ${f.money(s.worst)}</dd>
      <dt>أطول سلسلة خسائر</dt><dd class="num">${s.maxLosingStreak}</dd>
      ${s.avgHoldMs ? html`<dt>متوسط مدة الصفقة</dt><dd>${f.duration(s.avgHoldMs)}</dd>` : ''}
      <dt>شراء / بيع</dt><dd>${f.count(s.longs.n, f.TRADES)}: <span class="num">${f.money(s.longs.net)}</span> · ${f.count(s.shorts.n, f.TRADES)}: <span class="num">${f.money(s.shorts.net)}</span></dd>
    </dl>
    ${ls.length ? html`<h3>شو بتقول أرقامك</h3><ul class="advice">${ls.map((l) => html`<li class="${l.code === 'side' ? 'hold' : 'protect'}">${lessonText(l)}</li>`)}</ul>` : ''}
    <div class="tbl-wrap"><table class="tbl">
      <thead><tr><th>العملة</th><th>صفقات</th><th>ربح</th><th>الصافي</th></tr></thead>
      <tbody>${s.byCoin.slice(0, 12).map((c) => html`<tr><td>${c.coin}</td><td class="num">${c.n}</td><td class="num">${Math.round((c.wins / c.n) * 100)}%</td><td class="num ${c.net >= 0 ? 'long-t' : 'short-t'}">${f.money(c.net)}</td></tr>`)}</tbody>
    </table></div>
    <h3>آخر الصفقات</h3>
    <ul class="rows">${pv.trips.slice(-15).reverse().map((t) => html`<li class="row compact">
      <div class="name"><b>${t.coin}</b><small>${f.SIDE_AR[t.side]}${t.partial ? ' · بدايتها قبل السجل' : ''}</small></div>
      <div class="sub"><span>${f.day(t.closeTime)}</span><span>الدخول <span class="num">${f.price(t.entryPx)}</span></span><span>الخروج <span class="num">${f.price(t.exitPx)}</span></span><span>الرسوم <span class="num">${f.money(t.fees)}</span></span></div>
      <div class="end"><span class="num ${t.net > 0 ? 'long-t' : 'short-t'}">${f.money(t.net)}</span></div>
    </li>`)}</ul>`;
}

export function render() {
  const addr = db.settings.evmAddress;
  const head = html`<h1>مراكزي</h1><p class="fine">قراءة فقط من Hyperliquid (المحرك اللي وراء Phantom Perps). القواعد هون آلية وشفافة، والقرار والتنفيذ إلك.</p>`;
  if (!EVM_RE.test(addr || '')) {
    return html`${head}<div class="note calm">أضف عنوان إيثريوم تبع Phantom (اللي بتستخدمه لـ Perps) لتشوف مراكزك ونصيحة لكل مركز ونتيجتك الحقيقية.</div><a class="btn primary" href="#/wallet">أضف العنوان</a>`;
  }
  if (!pv.loading && (pv.addr !== addr || Date.now() - pv.at > STALE_MS)) load();
  if (pv.loading && !pv.rows.length && !pv.stats) return html`${head}${progressLine('قراءة المراكز والأوامر وسجل التنفيذ…')}`;
  if (pv.error) return html`${head}${errorNote(pv.error, 'reload-positions')}`;
  const acct = pv.account;
  return html`${head}
    ${acct ? html`<dl class="kv panel"><dt>قيمة الحساب</dt><dd class="num">${f.money(acct.accountValue)}</dd><dt>قابل للسحب</dt><dd class="num">${f.money(acct.withdrawable)}</dd><dt>آخر تحديث</dt><dd>${f.ago(pv.at)}</dd></dl>` : ''}
    ${dayGuard(acct)}
    <div class="btn-row"><button class="btn" data-act="reload-positions">حدّث الآن</button></div>
    <h2>المراكز المفتوحة</h2>
    ${pv.rows.length ? pv.rows.map(card) : html`<p class="muted">لا توجد مراكز مفتوحة.</p>`}
    <h2>نتيجتك الحقيقية</h2>
    <p class="fine">من سجل التنفيذ على Hyperliquid: كل صفقة من فتح المركز لإغلاقه، والصافي بعد رسوم Hyperliquid وPhantom.</p>
    ${performance()}
    ${disclaimer()}`;
}

export const actions = {
  'reload-positions': () => { pv = { ...pv, at: 0, error: null }; rerender(); },
};
