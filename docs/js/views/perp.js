import { html, copyText, toast } from '../ui/dom.js';
import * as f from '../ui/format.js';
import { db, addWatch, addJournal, setSettings } from '../store.js';
import { state, perpSettings, currentPaused } from '../state.js';
import { marketDetail, evidenceFromScan, PHANTOM_FEE_PCT } from '../engines/perps.js';
import { STRATEGIES, strategyById, tfLabel } from '../ta/strategies.js';
import { positionSize, fundingCost } from '../ta/risk.js';
import { perpChart, equityChart } from '../ui/chart.js';
import { sidePill, stamp, evidenceLine, trendWord, progressLine, errorNote, disclaimer } from '../ui/parts.js';
import { rerender, currentHash } from '../ui/bus.js';
import { robustness } from '../ta/robust.js';
import { classifyQuality } from '../ta/backtest.js';
import { apr } from '../engines/context.js';
import { trackPaper, isTracked } from '../paperbook.js';
import { perpAsPick } from '../phonePicks.js';
import { judgement, levTable, priceLine } from '../ui/judge.js';

let v = { coin: null };
let charts = [];

const bestStrategy = (d) => Object.values(d.evals).slice().sort((a, b) => b.all.expectancyR - a.all.expectancyR)[0]?.id;

async function load(coin) {
  v = { coin, data: null, error: null, loading: true, lev: null, strat: null };
  try {
    const d = await marketDetail(coin, perpSettings(), evidenceFromScan(state.perps, currentPaused()));
    if (v.coin !== coin) return;
    v.data = d;
    v.lev = d.plan?.leverage ?? null;
    v.strat = d.signal?.strategy || bestStrategy(d);
  } catch (e) {
    if (v.coin === coin) v.error = e.message || 'خطأ غير معروف';
  }
  if (v.coin !== coin) return;
  v.loading = false;
  if (currentHash() === `#/perp/${encodeURIComponent(coin)}`) rerender();
}

function sizing(d) {
  const p = d.plan;
  const s = db.settings;
  return positionSize({ balance: s.accountUsd, riskPct: s.riskPct, entry: p.entry, stop: p.stop, leverage: v.lev, feePct: PHANTOM_FEE_PCT, maxLeverage: d.market.maxLeverage });
}

function qtyText(q, d) {
  const dec = Math.min(6, Math.max(0, d.market.szDecimals ?? 4));
  return `${q.toFixed(dec)} ${d.coin}`;
}

function sizingRows(d) {
  const z = sizing(d);
  const f8 = Number.isFinite(d.market.funding) ? fundingCost({ notional: z.notional, hourlyRate: d.market.funding, hours: 8, side: d.plan.side }) : null;
  const liqSign = d.plan.side === 'long' ? -1 : 1;
  return html`
    <dt>الكمية</dt><dd><span class="num">${qtyText(z.qty, d)}</span></dd>
    <dt>قيمة المركز</dt><dd><span class="num">${f.money(z.notional)}</span></dd>
    <dt>الهامش المطلوب</dt><dd><span class="num">${f.money(z.margin)}</span></dd>
    <dt>خسارتك عند الوقف</dt><dd><span class="num short-t">${f.money(z.riskUsd)}</span> <span class="fine">مع الرسوم</span></dd>
    <dt>رسوم الدخول والخروج</dt><dd><span class="num">${f.money(z.feesUsd)}</span> <span class="fine num">(${z.feeOnMarginPct.toFixed(1)}% من الهامش)</span></dd>
    <dt>سعر التصفية</dt><dd><span class="num">${f.price(z.liqPrice)}</span> <span class="fine num">(${f.pct(z.liqDistPct * liqSign, 2)})</span></dd>
    ${f8 !== null ? html`<dt>التمويل كل 8 ساعات</dt><dd><span class="num ${f8 > 0 ? 'short-t' : 'long-t'}">${f8 > 0 ? 'تدفع' : 'تقبض'} ${f.money(Math.abs(f8))}</span></dd>` : ''}`;
}

function sizingWarn(d) {
  const z = sizing(d);
  if (z.liqBeforeStop) return html`<div class="note danger">التصفية أقرب من وقف الخسارة بهذه الرافعة. السعر يصفّيك قبل ما يوصل للوقف. خفّض الرافعة.</div>`;
  if (!z.safe) return html`<div class="note">التصفية قريبة من الوقف (أقل من 1.5 ضعف مسافته). أي انزلاق أو فتيلة قد تصفيك. الرافعة الآمنة حتى ${d.plan.safeLeverage}×.</div>`;
  if (z.cappedByBalance) return html`<div class="note calm">رصيدك لا يكفي لحجم المخاطرة المطلوب بهذه الرافعة، فالحجم محدود بالرصيد.</div>`;
  return html`<p class="fine">بهذه الرافعة التصفية بعيدة بما يكفي عن الوقف. الخسارة محسوبة على الوقف، والرافعة تغيّر الهامش فقط.</p>`;
}

function planText(d) {
  const p = d.plan;
  const s = d.signal;
  const z = sizing(d);
  const strat = strategyById(s.strategy);
  return [
    `${d.coin} ${f.SIDE_AR[p.side]} — ${strat?.name} (فريم ${tfLabel(d.tf)})`,
    `الدخول: ${f.price(p.limitEntry ?? p.entry)} | الوقف: ${f.price(p.stop)} (${f.pct(p.stopPct * (p.side === 'long' ? -1 : 1), 2)})`,
    `الأهداف: ${p.targets.map(f.price).join(' / ')}`,
    `الرافعة: ${f.lev(v.lev)} (الآمنة حتى ${f.lev(p.safeLeverage)}) | التصفية: ${f.price(z.liqPrice)}`,
    `الكمية: ${qtyText(z.qty, d)} | الهامش: ${f.money(z.margin)} | المخاطرة: ${f.money(z.riskUsd)}`,
    evidenceLine(d.evals[s.strategy]),
    'مونر هنتر — للتحليل الشخصي وليست نصيحة مالية',
  ].join('\n');
}

function backtestTable(d) {
  return html`
    <div class="tbl-wrap"><table class="tbl">
      <thead><tr><th>الاستراتيجية</th><th>الجودة</th><th>صفقات</th><th>ربح</th><th>متوسط</th><th>عامل الربح</th><th>أقصى تراجع</th><th>آخر 30%</th><th>كل الأسواق</th></tr></thead>
      <tbody>${STRATEGIES.map((st) => {
        const e = d.evals[st.id];
        const a = e.all;
        return html`<tr>
          <td>${st.name}</td><td>${f.QUALITY_AR[e.quality]}</td><td class="num">${a.n}</td>
          <td class="num">${a.n ? `${Math.round(a.winRate)}%` : '—'}</td><td class="num">${a.n ? f.r(a.expectancyR) : '—'}</td>
          <td class="num">${a.n ? (Number.isFinite(a.profitFactor) ? a.profitFactor.toFixed(2) : '∞') : '—'}</td>
          <td class="num">${a.n ? `${a.maxDrawdownR.toFixed(1)}R` : '—'}</td><td class="num">${e.oos.n ? f.r(e.oos.expectancyR) : '—'}</td>
          <td class="num">${e.pooled?.n ? `${f.r(e.pooled.expectancyR)} · ${e.pooled.n}` : '—'}</td>
        </tr>`;
      })}</tbody>
    </table></div>
    <p class="fine">«كل الأسواق»: نفس الاستراتيجية على كل الأسواق المفحوصة مع بعض (متوسط الصفقة · عدد الصفقات). عيّنة أكبر بكثير من سوق واحد، فالتقييم يعتمد عليها كمان.${(() => { const cut = STRATEGIES.filter((st) => d.evals[st.id]?.btcFiltered).map((st) => st.name); return cut.length ? ` صفقات عكس اتجاه البيتكوين مستبعدة من: ${cut.join('، ')}، لأنها خسرت تاريخياً.` : ''; })()}</p>`;
}

function tradesTable(d) {
  const tr = d.evals[v.strat]?.trades || [];
  if (!tr.length) return html`<p class="muted">هذه الاستراتيجية لم تفتح صفقات في الفترة المختبرة.</p>`;
  return html`
    <div class="tbl-wrap"><table class="tbl">
      <thead><tr><th>الدخول</th><th>الاتجاه</th><th>سعر الدخول</th><th>الخروج</th><th>السبب</th><th>النتيجة</th></tr></thead>
      <tbody>${tr.slice(-12).reverse().map((t) => html`<tr>
        <td>${f.day(t.entryTime)} <span class="num">${f.clock(t.entryTime)}</span></td>
        <td>${t.side === 'long' ? 'شراء' : 'بيع'}</td>
        <td class="num">${f.price(t.entry)}</td><td class="num">${f.price(t.exit)}</td>
        <td>${f.REASON_AR[t.reason]}</td><td class="num ${t.R > 0 ? 'long-t' : 'short-t'}">${f.r(t.R)}</td>
      </tr>`)}</tbody>
    </table></div>`;
}

let rb = { key: null, val: null };
const VERDICT_AR = {
  steady: 'الأفضلية ظاهرة بكل فترات التاريخ المختبر.',
  mostly: 'الأفضلية ظاهرة بأغلب الفترات.',
  patchy: 'متقلبة: الربح جاي من فترة وحدة تقريباً، فلا تعتمد عليها كتير.',
  thin: 'الصفقات قليلة لنحكم على الثبات.',
};

function robustPanel(d) {
  const e = d.evals[v.strat];
  if (!e?.trades?.length) return '';
  const key = `${d.coin}|${v.strat}|${db.settings.riskPct}|${d.lastClose}`;
  if (rb.key !== key) rb = { key, val: robustness(e, { from: Math.min(250, Math.floor(d.ctx.n * 0.25)), to: d.ctx.n, riskPct: db.settings.riskPct }) };
  const r = rb.val;
  const mc = r.mc;
  return html`
    <h3>هل النتيجة ثابتة؟</h3>
    <div class="folds">${r.folds.map((x, k) => html`<div class="${x.n ? (x.expectancyR > 0 ? 'pos' : 'neg') : ''}"><span class="fine">الربع ${k + 1}</span><b class="num">${x.n ? f.r(x.expectancyR) : '—'}</b><span class="fine">${x.n ? f.count(x.n, f.TRADES) : "بلا صفقات"}</span></div>`)}</div>
    <p class="fine">قسمنا التاريخ المختبر لأربع فترات متساوية. ${VERDICT_AR[r.verdict]}${classifyQuality({ all: e.all, oos: e.oos, pooled: e.pooled }) !== e.quality ? ' لهيك التطبيق نزّل تقييمها درجة.' : ''}</p>
    ${mc ? html`<dl class="kv panel">
      <dt>المحاكاة</dt><dd>${mc.runs} ترتيب عشوائي لنفس الـ${f.count(mc.n, f.TRADES)}، بمخاطرة ${mc.riskPct}% من الرصيد للصفقة</dd>
      <dt>أقصى تراجع: عادةً / بأسوأ 5%</dt><dd class="num">${mc.maxDdPct.p50.toFixed(1)}% / ${mc.maxDdPct.p95.toFixed(1)}%</dd>
      <dt>الرصيد بعد ${f.count(mc.n, f.TRADES)}</dt><dd>عادةً <span class="num">${f.pct(mc.finalPct.p50, 1)}</span>، وبـ 90% من الحالات بين <span class="num">${f.pct(mc.finalPct.p5, 1)}</span> و<span class="num">${f.pct(mc.finalPct.p95, 1)}</span></dd>
      <dt>احتمال تنتهي خسران</dt><dd class="num">${Math.round(mc.probLoss)}%</dd>
      <dt>احتمال تراجع ${mc.ruinPct}%</dt><dd class="num ${mc.probRuin >= 5 ? 'short-t' : ''}">${mc.probRuin.toFixed(1)}%</dd>
    </dl>
    <p class="fine">الأرقام بتفترض إنه المستقبل بيشبه الماضي، وهو غالباً أصعب. إذا «أسوأ 5%» كبير عليك، نزّل المخاطرة للصفقة وشوف كيف بيتغير.</p>` : ''}`;
}

const VENUE_AR = { HlPerp: 'Hyperliquid (Phantom)', BinPerp: 'Binance', BybitPerp: 'Bybit' };
const hourLabel = (h) => `${String(h).padStart(2, '0')}:00`;

function crowdText(cr) {
  const side = cr.side === 'long' ? 'الشراء (اللونغ)' : 'البيع (الشورت)';
  const payer = cr.side === 'long' ? 'الشاري' : 'البايع';
  const where = cr.confirmed ? ' وعلى Binance وBybit كمان' : cr.hlOnly ? '، بس المنصات الثانية طبيعية، يعني الزحمة على Hyperliquid لحالها' : '';
  const week = cr.persistent ? ' وهالشي مستمر من أسبوع.' : '';
  const risk = cr.side === 'long' ? 'أي هبوط مفاجئ ممكن يصفّي ناس كتير ويسرّع النزول.' : 'أي صعود مفاجئ ممكن يصفّي ناس كتير ويسرّع الطلوع.';
  return `جهة ${side} مزدحمة: ${payer} بيدفع ${Math.abs(cr.apr).toFixed(0)}% سنوياً على Hyperliquid${where}.${week} ${risk}`;
}

function contextPanel(d) {
  const c = d.context;
  if (!c) return '';
  const cr = c.crowd;
  const p = d.plan;
  const h = c.hours;
  return html`
    <h2>التمويل والازدحام</h2>
    ${cr?.side ? html`<div class="note ${cr.level === 'extreme' ? 'danger' : ''}">${crowdText(cr)}</div>` : html`<p class="fine">التمويل طبيعي: ما في جهة مزدحمة بشكل واضح على ${d.coin}.</p>`}
    ${cr?.side && p && p.side === cr.side && Number.isFinite(p.funding8h) ? html`<div class="note">خطتك مع الجهة المزدحمة. التمويل على حجم الخطة حوالي ${f.money(Math.abs(p.funding8h))} كل 8 ساعات، وإذا انقلب السوق بيكون الخروج زحمة.</div>` : ''}
    ${c.venues.length ? html`<div class="tbl-wrap"><table class="tbl"><thead><tr><th>المنصة</th><th>التمويل بالساعة</th><th>سنوياً</th></tr></thead><tbody>
      ${c.venues.map((x) => html`<tr><td>${VENUE_AR[x.venue] || x.venue}</td><td class="num">${(x.hourly * 100).toFixed(4)}%</td><td class="num ${x.hourly > 0 ? 'short-t' : 'long-t'}">${apr(x.hourly).toFixed(1)}%</td></tr>`)}
    </tbody></table></div>
    <p class="fine">موجب يعني الشاري بيدفع للبايع، وسالب العكس. تمويل Binance وBybit محوّل لمعدل بالساعة للمقارنة.</p>` : ''}
    ${c.funding ? html`<p class="fine">متوسط التمويل على Hyperliquid آخر 7 أيام ${apr(c.funding.avg7d).toFixed(1)}% سنوياً، وآخر 24 ساعة ${Number.isFinite(c.funding.avg24h) ? apr(c.funding.avg24h).toFixed(1) : '—'}%. الشاري دفع بـ ${Math.round(c.funding.positiveShare * 100)}% من الساعات.</p>` : ''}
    ${c.book ? html`<h2>عمق دفتر الأوامر</h2>
      <div class="tbl-wrap"><table class="tbl"><thead><tr><th>ضمن</th><th>طلبات شراء</th><th>عروض بيع</th><th>الميزان</th></tr></thead><tbody>
        ${c.book.bands.filter((b) => b.pct === 0.5 || b.pct <= c.book.reachPct + 0.01).map((b) => html`<tr><td class="num">±${b.pct}%</td><td class="num">${f.usd(b.bid)}</td><td class="num">${f.usd(b.ask)}</td><td class="${b.imbalance > 0.1 ? 'long-t' : b.imbalance < -0.1 ? 'short-t' : ''}">${b.imbalance > 0.1 ? 'شراء أقوى' : b.imbalance < -0.1 ? 'بيع أقوى' : 'متوازن'}</td></tr>`)}
      </tbody></table></div>
      ${c.book.walls.length ? html`<ul class="advice">${c.book.walls.map((w) => html`<li class="watch">جدار ${w.side === 'bid' ? 'شراء' : 'بيع'} عند <span class="num">${f.price(w.px)}</span> (<span class="num">${f.usd(w.usd)}</span>، <span class="num">${f.pct(w.distPct, 2)}</span>). ${w.side === 'bid' ? 'ممكن يوقف الهبوط مؤقتاً' : 'ممكن يوقف الصعود مؤقتاً'}، بس الجدران أحياناً بتنسحب.</li>`)}</ul>` : ''}` : ''}
    ${h ? html`<h2>أنشط الساعات</h2>
      <div class="hours" role="img" aria-label="متوسط حركة الشمعة حسب الساعة">${h.hours.map((x) => html`<span class="${h.busiest.includes(x.h) ? 'top' : ''}" style="height:${x.range ? Math.max(4, Math.round((x.range / h.maxRange) * 100)) : 0}%" title="${hourLabel(x.h)}"></span>`)}</div>
      <div class="hours-axis"><span>00</span><span>06</span><span>12</span><span>18</span><span>23</span></div>
      <p class="fine">بتوقيت جهازك، آخر ${h.days} يوم. الأنشط: <span class="num">${h.busiest.map(hourLabel).join('، ')}</span>. الأهدأ: <span class="num">${h.quietest.map(hourLabel).join('، ')}</span>. وقت النشاط الأهداف بتنضرب أسرع، بس الانزلاق والفتايل أكبر.</p>` : ''}`;
}

export function render({ coin }) {
  if (v.coin !== coin) load(coin);
  const back = html`<a class="btn" href="#/perps">كل الأسواق</a>`;
  if (v.loading) return html`<h1>${coin}</h1>${progressLine('تحميل الشارت والاختبار التاريخي…')}`;
  if (v.error) return html`<h1>${coin}</h1>${errorNote(v.error, 'reload-perp')}${back}`;
  const d = v.data;
  const m = d.market;
  const s = d.signal;
  const p = d.plan;
  const strat = s ? strategyById(s.strategy) : null;
  const t = d.trend;
  const ctxN = d.ctx.n - 1;
  const pick = s && p ? perpAsPick(d) : null;
  return html`
    <h1>${d.coin} <span class="h-sub num">حتى ${m.maxLeverage}×</span></h1>
    <div class="brief-meta">
      <span class="num">${f.price(d.price)}</span>
      <span class="num ${d.change24h >= 0 ? 'long-t' : 'short-t'}">${f.pct(d.change24h)} خلال 24 ساعة</span>
      <span>فريم ${tfLabel(d.tf)}</span>
      ${m.onlyIsolated ? html`<span>هامش معزول فقط</span>` : ''}
    </div>

    ${pick ? judgement(pick) : ''}
    ${s && p ? html`
      <div class="ticket">
        <div class="ticket-head">
          <div class="ticket-coin"><b>${d.coin}</b>${sidePill(s.side)}</div>
          ${stamp(d.quality)}
          <div class="ticket-meta"><span>${strat?.name}</span><span>${f.ago(s.time)}</span><span class="status ${s.status}">${f.STATUS_AR[s.status]}</span></div>
        </div>
        <div class="perf" aria-hidden="true"></div>
        <div class="ticket-body">
          <dl class="levels">
            <dt>الدخول</dt><dd><span class="num">${f.price(p.limitEntry ?? p.entry)}</span></dd><span class="delta">${p.limitEntry ? 'أمر محدد عند سعر الإشارة' : 'من السعر الحالي'}</span>
            <dt>الوقف</dt><dd><span class="num short-t">${f.price(p.stop)}</span></dd><span class="delta num">${f.pct(p.stopPct * (p.side === 'long' ? -1 : 1), 2)}</span>
          </dl>
          ${pick ? priceLine(pick) : ''}
          <div class="targets">${p.targets.map((x, k) => html`<div><span>هدف ${k + 1}${k === 1 ? ' (الرئيسي)' : ''}</span><b class="num">${f.price(x)}</b></div>`)}</div>
          <p class="fine">عند الهدف الأول انقل الوقف لسعر الدخول. العائد بعد الرسوم حتى الهدف الرئيسي ${f.r(p.rrNet)} (الرسوم ${p.feeR.toFixed(2)}R).</p>
          <ul class="reasons">${s.reasons.map((x) => html`<li>${x}</li>`)}</ul>
          <div class="evidence">${evidenceLine(d.evals[s.strategy])}</div>
        </div>
      </div>
      ${s.status === 'missed' ? html`<div class="note">السعر ابتعد عن نقطة الإشارة. لا تطارده؛ إن أردت الدخول ضع أمراً محدداً عند سعر الإشارة.</div>` : ''}
      <div class="btn-row">
        <button class="btn primary" data-act="copy-perp">انسخ الخطة</button>
        <button class="btn" data-act="watch-perp">راقب الصفقة</button>
        <button class="btn" data-act="journal-perp">سجّل في الدفتر</button>
        <button class="btn" data-act="paper-perp">${isTracked(d) ? 'متتبَّعة تجريبياً ✓' : 'تتبّع تجريبياً'}</button>
      </div>` : html`
      <div class="note calm">لا توجد إشارة صالحة الآن على ${d.coin}. ${s ? `آخر إشارة (${strat?.name}) ${f.STATUS_AR[s.status]}.` : 'الاستراتيجيات الرابحة تاريخياً على هذا السوق لم تعطِ إشارة جديدة.'}</div>`}

    <div class="chart-box"><div class="legend" id="perp-legend"></div><div class="chart" id="perp-chart" role="img" aria-label="شارت ${d.coin} مع مستويات الخطة"></div></div>
    <p class="fine">الخط الأزرق EMA21 والبرتقالي EMA50. الأسهم صفقات الاختبار التاريخي لاستراتيجية «${strategyById(v.strat)?.name}»، والدوائر مكان خروجها.</p>

    ${p ? html`
      <h2>الرافعة والحجم</h2>
      ${pick?.lev ? html`<div class="panel" id="lev-table">${levTable(pick.lev, pick.plan)}</div>` : ''}
      <div class="panel">
        <div class="field">
          <label for="lev">الرافعة <b class="num" id="lev-val">${f.lev(v.lev)}</b> — الآمنة حتى <span class="num">${f.lev(p.safeLeverage)}</span>، والحد في Phantom <span class="num">${m.maxLeverage}×</span></label>
          <input type="range" id="lev" min="1" max="${m.maxLeverage}" step="1" value="${v.lev}" data-input="lev" data-change="lev-done">
        </div>
        <div class="grid2">
          <div class="field"><label for="acct">رصيد الحساب $</label><input id="acct" type="number" inputmode="decimal" min="1" value="${db.settings.accountUsd}" data-change="acct"></div>
          <div class="field"><label for="risk">المخاطرة لكل صفقة %</label><input id="risk" type="number" inputmode="decimal" min="0.1" max="10" step="0.1" value="${db.settings.riskPct}" data-change="risk"></div>
        </div>
        <dl class="kv" id="sizing-out">${sizingRows(d)}</dl>
        <div id="lev-warn">${sizingWarn(d)}</div>
        <p class="fine">على ${d.coin} بأقصى رافعة (${m.maxLeverage}×) تحصل التصفية بحركة ${p.liqAtMaxPct.toFixed(2)}% فقط عكسك. الحجم هنا محسوب بحيث تخسر ${db.settings.riskPct}% من الرصيد عند الوقف مهما كانت الرافعة.</p>
      </div>` : ''}

    <h2>حالة السوق</h2>
    <dl class="kv panel">
      <dt>الاتجاه</dt><dd>${tfLabel(d.tf)}: ${trendWord(t.base)}، ${tfLabel(t.midTf)}: ${trendWord(t.mid)}، ${tfLabel(t.highTf)}: ${trendWord(t.high)}</dd>
      <dt>RSI / ADX</dt><dd class="num">${Math.round(d.ctx.rsi[ctxN])} / ${Math.round(d.ctx.adx[ctxN])}</dd>
      <dt>متوسط الحركة (ATR)</dt><dd class="num">${d.atrPct.toFixed(2)}%</dd>
      <dt>التمويل</dt><dd><span class="num">${Number.isFinite(m.funding) ? `${(m.funding * 100).toFixed(4)}%` : '—'}</span> بالساعة <span class="fine num">(${Number.isFinite(m.funding) ? `${(m.funding * 24 * 365 * 100).toFixed(1)}% سنوياً` : '—'})</span></dd>
      <dt>حجم 24 ساعة</dt><dd class="num">${f.usd(m.dayNtlVlm)}</dd>
      <dt>الفائدة المفتوحة</dt><dd class="num">${f.usd(m.openInterest * d.price)}</dd>
      ${d.book ? html`<dt>دفتر الأوامر</dt><dd>${d.book.imbalance > 0.1 ? 'ضغط شراء' : d.book.imbalance < -0.1 ? 'ضغط بيع' : 'متوازن'} <span class="fine num">(${(d.book.imbalance * 100).toFixed(0)}%، الفرق ${d.book.spreadPct?.toFixed(3)}%)</span></dd>` : ''}
    </dl>
    ${contextPanel(d)}

    <h2>الاختبار التاريخي على ${d.coin}</h2>
    <p class="fine">كل استراتيجية اختُبرت على ${d.ctx.n} شمعة من تاريخ هذا السوق: الدخول من افتتاح الشمعة التالية، الوقف قبل الهدف إذا لمسهما معاً، ورسوم Phantom على الدخول والخروج. «آخر 30%» تبين إن كانت ما زالت تعمل مؤخراً.</p>
    ${backtestTable(d)}
    <div class="chips" role="group" aria-label="اختر استراتيجية">
      ${STRATEGIES.map((st) => html`<button class="chip" data-act="perp-strat" data-v="${st.id}" aria-pressed="${String(v.strat === st.id)}">${st.name}</button>`)}
    </div>
    <p class="fine">${strategyById(v.strat)?.about}</p>
    <div class="chart-box"><div class="chart small" id="eq-chart" role="img" aria-label="منحنى النتائج التراكمية بالـ R"></div></div>
    ${robustPanel(d)}
    ${tradesTable(d)}
    <div class="btn-row">
      <a class="btn" href="${phantomLink(d.coin)}" target="_blank" rel="noopener noreferrer">افتح ${d.coin} في Phantom</a>
      <a class="btn" href="https://app.hyperliquid.xyz/trade/${encodeURIComponent(d.coin)}" target="_blank" rel="noopener noreferrer">الشارت على Hyperliquid</a>
    </div>
    <p class="fine">Phantom ينفّذ صفقات Perps عبر Hyperliquid، فالأسعار والرافعة القصوى هنا من نفس المصدر. التطبيق لا يرسل أي أمر؛ أنت تنفّذ بنفسك.</p>
    ${back}
    ${disclaimer()}`;
}

const phantomLink = (coin) => {
  const target = `https://app.hyperliquid.xyz/trade/${encodeURIComponent(coin)}`;
  return `https://phantom.app/ul/browse/${encodeURIComponent(target)}?ref=${encodeURIComponent(location.origin + location.pathname)}`;
};

export function mount() {
  unmount();
  const d = v.data;
  if (!d) return;
  const el = document.getElementById('perp-chart');
  if (el && globalThis.LightweightCharts) {
    const z = d.plan ? sizing(d) : null;
    const plan = d.plan ? { entry: d.plan.limitEntry ?? d.plan.entry, stop: d.plan.stop, targets: d.plan.targets, liq: z.liqPrice, leverage: v.lev } : null;
    const from = Math.max(0, d.ctx.n - 600);
    const cut = (a) => a.slice(from);
    charts.push(perpChart(el, document.getElementById('perp-legend'), {
      candles: cut(d.ctx.candles), ema21: cut(d.ctx.ema21), ema50: cut(d.ctx.ema50), plan, trades: d.evals[v.strat]?.trades || [],
    }));
  }
  const eq = document.getElementById('eq-chart');
  const tr = d.evals[v.strat]?.trades || [];
  if (eq && tr.length && globalThis.LightweightCharts) charts.push(equityChart(eq, tr));
}

export function unmount() {
  for (const c of charts) c.destroy();
  charts = [];
}

function refreshSizing() {
  const d = v.data;
  if (!d?.plan) return;
  const out = document.getElementById('sizing-out');
  const warn = document.getElementById('lev-warn');
  const val = document.getElementById('lev-val');
  const table = document.getElementById('lev-table');
  if (out) out.innerHTML = sizingRows(d).toString();
  if (warn) warn.innerHTML = sizingWarn(d).toString();
  if (val) val.textContent = f.lev(v.lev);
  const pick = table && perpAsPick(d);
  if (pick?.lev) table.innerHTML = levTable(pick.lev, pick.plan).toString();
}

export const inputs = {
  lev: (el) => { v.lev = Number(el.value); refreshSizing(); },
};

export const changes = {
  'lev-done': () => mount(),
  acct: (el) => { const x = Number(el.value); if (x > 0) { setSettings({ accountUsd: x }); refreshSizing(); } },
  risk: (el) => { const x = Number(el.value); if (x > 0 && x <= 10) { setSettings({ riskPct: x }); refreshSizing(); } },
};

export const actions = {
  'perp-strat': (el) => { v.strat = el.dataset.v; rerender(); },
  'reload-perp': () => { const c = v.coin; v = { coin: null }; location.hash = `#/perp/${encodeURIComponent(c)}`; rerender(); },
  'copy-perp': () => v.data?.plan && copyText(planText(v.data)),
  'watch-perp': () => {
    const d = v.data;
    if (!d?.plan) return;
    const z = sizing(d);
    addWatch({
      kind: 'perp', key: d.coin, coin: d.coin, symbol: d.coin, side: d.plan.side,
      entry: d.plan.limitEntry ?? d.plan.entry, stop: d.plan.stop, targets: d.plan.targets, liq: z.liqPrice, leverage: v.lev,
      strategy: d.signal.strategy, label: `${d.coin} ${f.SIDE_AR[d.plan.side]}`,
    });
    toast('أُضيفت للمراقبة. فعّل المراقبة من صفحة التنبيهات.', 'ok');
  },
  'paper-perp': () => {
    const d = v.data;
    if (!d?.plan) return;
    if (isTracked(d)) { toast('هالإشارة متتبَّعة تجريبياً من قبل', 'info'); return; }
    trackPaper(d);
    toast('أُضيفت للتداول التجريبي', 'ok');
    rerender();
  },
  'journal-perp': () => {
    const d = v.data;
    if (!d?.plan) return;
    const z = sizing(d);
    addJournal({
      kind: 'perp', symbol: d.coin, side: d.plan.side, entry: d.plan.limitEntry ?? d.plan.entry, stop: d.plan.stop,
      target: d.plan.target, leverage: v.lev, qty: z.qty, strategy: d.signal.strategy,
    });
    toast('سُجّلت في دفتر الصفقات', 'ok');
  },
};

