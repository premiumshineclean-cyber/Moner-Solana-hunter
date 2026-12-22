// The watcher on Railway, seen from the phone. In the order the questions come:
// is it up and does the Telegram bot answer; are its scores honest (what coins
// it judged really did); what its paper trades won and lost while nobody
// looked; and what those results taught it.
import { html } from '../ui/dom.js';
import * as f from '../ui/format.js';
import { server, serverUrl, loadServer, watchServer } from '../data/server.js';
import { strategyById } from '../ta/strategies.js';
import { factorAr } from '../engines/judge.js';
import { movedWeights, waitAr } from '../engines/outcomes.js';
import { verdictAr } from '../engines/score.js';
import { VERDICT_ICON } from '../ui/judge.js';
import { runLine, wireRuns, rateBars, weightBars, RATE_MIN } from '../ui/stats.js';
import { rerender } from '../ui/bus.js';
import { botSteps, disclaimer } from '../ui/parts.js';

const REASON_AR = { trail: 'وقف متحرك', stop: 'وقف الخسارة', time: 'انتهى الوقت', tp: 'الهدف', sl: 'الوقف', be: 'سعر الدخول' };
const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const word = (map, key) => (Object.hasOwn(map, key) ? map[key] : '');
const pct = (x, n = 1) => (n > 0 && fin(x) ? `${Math.round(x)}%` : '—');
const dot = (kind) => html`<span class="dot-ok ${kind}" aria-hidden="true"></span>`;
const tile = (label, value, cls = '') => html`<div class="tile ${cls}"><span>${label}</span><b class="num">${value}</b></div>`;
const signCls = (x) => (x > 0 ? 'long-t' : x < 0 ? 'short-t' : 'muted');

// --- the Telegram bot ------------------------------------------------------------------------

const BOT = {
  on: ['ok', 'البوت شغّال وعم يرد عليك', 'بيبعتلك أول ما تطلع فرصة، وبتقدر تسأله بأي وقت.'],
  waiting: ['warn', 'البوت جاهز وعم يستنى أول رسالة منك', 'افتحه على تيليجرام وابعتله أي شي. أول محادثة خاصة بتكتبله بتصير صاحبته، وما بيرد على غيرها.'],
  alerts: ['warn', 'التنبيهات شغّالة والأوامر مطفية', 'المتغيّر TELEGRAM_COMMANDS على السيرفر حاطّه على off. شيله إذا بدك الأزرار والأسئلة.'],
  busy: ['warn', 'في برنامج تاني عم يقرأ نفس البوت', 'التنبيهات بتوصل بس الأوامر واقفة. اعمل بوت جديد من @BotFather لهالسيرفر، وحط توكنه بالمتغيّر TELEGRAM_BOT_TOKEN.'],
  refused: ['bad', 'تيليجرام رفض التوكن', 'انسخه مرة تانية من @BotFather وحدّث المتغيّر TELEGRAM_BOT_TOKEN على السيرفر.'],
  dry: ['off', 'السيرفر بوضع التجربة', 'ما بيبعت ولا رسالة بهالوضع.'],
  none: ['off', 'البوت لسا مش مشغّل', 'ناقص خطوة وحدة منك: توكن البوت على السيرفر.'],
};
const COMMANDS = [['/top', 'أقوى 3 صفقات وليش، مع جدول الرافعة'], ['/early', 'مواضيع عم تسخن وما إلها عملة'], ['/trends', 'الترندات العالمية'], ['/market', 'حالة سولانا والسوق'], ['/paper', 'نتيجة الصفقات الوهمية'], ['/learn', 'شو تعلّم من النتائج'], ['/status', 'السيرفر والمصادر']];

function botSection(state) {
  const [kind, title, text] = Object.hasOwn(BOT, state) ? BOT[state] : ['off', 'ما منعرف حالة البوت', 'نسخة السيرفر أقدم من التطبيق، وما بتحكي عن البوت.'];
  const works = ['on', 'waiting'].includes(state);
  return html`<section class="panel bot" aria-label="بوت تيليجرام">
    <h2>بوت تيليجرام</h2>
    <p class="bot-state">${dot(kind)}<b>${title}</b></p>
    <p>${text}</p>
    ${state === 'none' ? botSteps() : ''}
    ${works ? html`<details class="fold" data-k="bot-cmds"><summary>شو فيك تسأله</summary><dl class="cmds">${COMMANDS.map(([c, d]) => html`<dt class="num">${c}</dt><dd>${d}</dd>`)}<dt>أي عنوان عملة</dt><dd>فحص كامل: الدرجة والتوصية والمستويات</dd></dl></details>` : ''}
  </section>`;
}

// --- are the scores honest? --------------------------------------------------------------------
// Every coin the server judged is watched for a day, bought or not. If
// "suitable" does not beat the average here, the score is not worth following.

const KINDS = [['meme', 'ميمز'], ['launch', 'إطلاقات']];
let calKind = '';

function honestLine(k) {
  const { all, verdicts } = k;
  const e = verdicts?.enter;
  const name = html`«${verdictAr('enter')}»`;
  if (!(e?.n >= RATE_MIN)) return html`لسا ما في ${RATE_MIN} عملات أخدت ${name} وكمّلت يومها، فما منقدر نحكم على التوصية.`;
  const [mine, avg] = [e.upPct, all.upPct].map((x) => html`<b class="num">${pct(x)}</b>`);
  if (Math.abs(e.upPct - all.upPct) < 3) return html`${name} عم تعطي متل المعدّل العام تقريباً (${mine} مقابل ${avg}): التوصية لسا ما أثبتت حالها.`;
  return e.upPct > all.upPct
    ? html`${name} نجحت ${mine}، والمعدّل العام ${avg}: التوصية عم تفرق.`
    : html`<b class="warn-t">انتبه:</b> ${name} نجحت ${mine} بس، أقل من المعدّل العام ${avg}. لا تعتمد عليها لحد ما تتحسن.`;
}

function honestSection(o) {
  if (!o?.kinds) return '';
  const has = KINDS.filter(([k]) => o.kinds[k]);
  const best = [...has].sort((a, b) => (o.kinds[b[0]].all?.n || 0) - (o.kinds[a[0]].all?.n || 0))[0]?.[0];
  const kind = has.some(([k]) => k === calKind) ? calKind : best;
  const k = o.kinds[kind];
  if (!k) return '';
  const n = k.all?.n || 0;
  const band = (b) => ({ name: html`<span class="num">${b.to >= 100 ? `${b.from}+` : `${b.from}–${b.to - 1}`}</span>`, pct: b.upPct, n: b.n });
  return html`<h2>هل الدرجة صادقة؟</h2>
    <p class="fine">كل عملة بيحكم عليها السيرفر بتنتابع ${o.rule?.hours || 24} ساعة، اشتريناها أو لأ. «نجحت» يعني طلعت <span class="num">${o.rule?.upPct}%</span> قبل ما تنزل <span class="num">${o.rule?.downPct}%</span>.</p>
    <div class="chips" role="group" aria-label="نوع العملات">${has.map(([id, ar]) => html`<button class="chip" data-act="cal-kind" data-v="${id}" aria-pressed="${String(id === kind)}">${ar} <span class="num">${o.kinds[id].all?.n || 0}</span></button>`)}</div>
    ${n ? html`<p class="cal-say">${honestLine(k)}</p>
      <h3>حسب التوصية</h3>
      ${rateBars(['enter', 'wait', 'risky'].map((v) => ({ name: verdictAr(v), icon: VERDICT_ICON[v], cls: `v-${v}`, pct: k.verdicts?.[v]?.upPct, n: k.verdicts?.[v]?.n || 0 })), { mark: k.all.upPct })}
      <h3>حسب الدرجة</h3>
      ${rateBars([...(k.bands || [])].reverse().map(band), { mark: k.all.upPct })}
      <p class="fine">الخط العمودي هو المعدّل العام <span class="num">${pct(k.all.upPct)}</span> من ${f.count(n, f.COINS)}${fin(k.all.x2Pct) ? html`، و<span class="num">${pct(k.all.x2Pct)}</span> منها تضاعف سعرها` : ''}. ما منرسم نسبة من أقل من ${RATE_MIN} نتائج.</p>`
      : html`<p class="muted">${k.open ? `${f.count(k.open, f.COINS)} عم تنتابع هلق.` : 'لسا ما في عملات بالمتابعة.'} أول نتيجة بتكمل بعد 24 ساعة.</p>`}`;
}

// --- paper trades on memes and launches ----------------------------------------------------------

const HORIZON_AR = [['h1', 'بعد ساعة'], ['h4', 'بعد 4 ساعات'], ['h24', 'بعد يوم']];

function horizons(h, say) {
  if (!h || !HORIZON_AR.some(([k]) => h[k]?.n)) return '';
  return html`<dl class="gauges">${HORIZON_AR.map(([k, ar]) => {
    const v = h[k] || {};
    return html`<div><dt>${ar}</dt><dd>${v.n ? html`ربحانة <span class="num">${pct(v.winRate)}</span>` : '—'}</dd><span class="bar" aria-hidden="true"><i style="inline-size:${v.n ? Math.round(v.winRate) : 0}%"></i></span><small>${v.n ? say(v) : 'لسا ما وصلها حدا'}</small></div>`;
  })}</dl>`;
}

function spotRow(t) {
  const now = t.status === 'open' ? (t.last / t.entry - 1) * 100 : t.pnlPct;
  const reach = fin(t.upPct) && fin(t.downPct);
  return html`<li class="row compact ${t.status === 'closed' ? (t.pnlPct > 0 ? 'win' : 'loss') : ''}">
    <div class="name"><b>${t.symbol || t.mint.slice(0, 6)}</b><small>${t.kind === 'launch' ? 'إطلاق' : 'ميم'}${t.tier === 'enter' ? ' · مناسبة' : t.tier === 'test' ? ' · تجريبية' : ''}</small></div>
    <div class="sub">${t.half ? html`<span class="long-t">باع النص عند <span class="num">2x</span></span>` : ''}${t.status === 'closed' ? html`<span>${REASON_AR[t.exitReason] || t.exitReason}</span><span>${f.ago(t.exitAt)}</span>` : html`<span>دخول <span class="num">${f.price(t.entry)}</span></span><span>${f.ago(t.at)}</span>`}${reach ? html`<span>أعلى <span class="num">${f.pct(t.upPct, 0)}</span></span><span>أدنى <span class="num">${f.pct(t.downPct, 0)}</span></span>` : ''}</div>
    <div class="end num ${signCls(now)}">${fin(now) ? f.pct(now) : '—'}</div>
  </li>`;
}

// A long list shows its newest few; the rest opens on a tap.
const SHOW = 5;
const listing = (rows, key, title) => html`<ul class="rows">${rows.slice(0, SHOW)}</ul>${rows.length > SHOW ? html`<details class="fold more-rows" data-k="${key}"><summary>${title} <small class="muted"><span class="num">${rows.length - SHOW}</span></small></summary><ul class="rows">${rows.slice(SHOW)}</ul></details>` : ''}`;

// Before the first result one line says so; a table of dashes says nothing.
const noneYet = html`<p class="muted">لسا ما تسكّرت ولا صفقة. أول نتيجة بتطلع هون لحالها.</p>`;

function spotSection(sp) {
  const st = sp.stats;
  const { launch: L, meme: M } = st.byKind;
  const line = (name, x) => html`<tr><th scope="row">${name}</th><td class="num">${x.n}</td><td class="num">${pct(x.winRate, x.n)}</td><td class="num ${x.n ? signCls(x.avgPct) : 'muted'}">${x.n && fin(x.avgPct) ? f.pct(x.avgPct, 0) : '—'}</td><td class="num">${x.n ? x.hit2x : '—'}</td></tr>`;
  return html`<h2>صفقات الميم والإطلاقات الوهمية</h2>
    <p class="fine">بدون مصاري: السيرفر بيشتري وهمياً كل إطلاق نظيف بيختاره وكل ميم بمنطقة الدخول. بيبيع النص عند <span class="num">2x</span> وبيرفع الوقف لسعر الدخول، وبعدها وقف متحرك <span class="num">40%</span> تحت القمة، وبينحسب <span class="num">3%</span> تكاليف.</p>
    ${L.n || M.n ? html`<div class="tbl-wrap"><table class="tbl sum">
      <thead><tr><th scope="col">المجموعة</th><th scope="col">مسكّرة</th><th scope="col">ربحت</th><th scope="col">المتوسط</th><th scope="col">وصلت 2x</th></tr></thead>
      <tbody>${st.byTier ? html`${line('مناسبة للدخول', st.byTier.enter)}${line('تجريبية للتعلّم', st.byTier.test)}` : ''}${line('إطلاقات', L)}${line('ميمز', M)}</tbody>
    </table></div>
    ${st.byTier ? html`<p class="fine">«تجريبية» يعني درجتها تحت حد الدخول: السيرفر بيجرّبها ليتعلّم منها، وما بينصحك فيها.</p>` : ''}` : noneYet}
    ${horizons(st.horizons, (v) => html`وسطي <span class="num">${f.pct(v.medianPct, 0)}</span>`)}
    ${fin(st.avgUpPct) && fin(st.avgDownPct) ? html`<p>الصفقة وسطياً وصلت لأعلى <b class="num long-t">${f.pct(st.avgUpPct, 0)}</b> ونزلت لأدنى <b class="num short-t">${f.pct(st.avgDownPct, 0)}</b> من سعر الدخول.</p>` : ''}
    ${runLine(sp.equity, { title: 'مجموع الربح لو كل صفقة بنفس المبلغ', unit: '%' })}
    ${sp.open.length ? html`<h3>مفتوحة هلق <span class="muted num">${sp.open.length}</span></h3>${listing(sp.open.map(spotRow), 'spot-open', 'باقي المفتوحة')}` : ''}
    ${sp.closed.length ? html`<h3>آخر النتائج</h3>${listing(sp.closed.map(spotRow), 'spot-closed', 'نتائج أقدم')}` : ''}`;
}

// --- paper trades on leverage ------------------------------------------------------------------------

const stratName = (id) => strategyById(id)?.name || id;
const reachR = (t) => (fin(t.mfeR) && fin(t.maeR) ? html`<span>أعلى <span class="num">${f.r(t.mfeR, 1)}</span></span><span>أدنى <span class="num">${f.r(t.maeR, 1)}</span></span>` : '');

function perpSection(pp) {
  const s = pp.stats;
  const open = pp.open.map((t) => html`<li class="row compact">
    <div class="name"><b>${t.coin}</b><span class="side ${t.side}">${f.SIDE_AR[t.side]}</span></div>
    <div class="sub"><span>${stratName(t.strategy)}</span><span>دخول <span class="num">${f.price(t.entry)}</span></span><span>وقف <span class="num">${f.price(t.stop)}</span></span>${reachR(t)}</div>
    <div class="end muted">${t.status === 'pending' ? 'بانتظار التنفيذ' : 'مفتوحة'}</div>
  </li>`);
  const done = pp.recent.map((t) => html`<li class="row compact ${t.R > 0 ? 'win' : t.R < 0 ? 'loss' : ''}">
    <div class="name"><b>${t.coin}</b><span class="side ${t.side}">${f.SIDE_AR[t.side]}</span></div>
    <div class="sub"><span>${stratName(t.strategy)}</span><span>${REASON_AR[t.reason] || (t.status === 'closed' ? 'مسكّرة' : 'ما تنفّذت')}</span>${t.exitAt ? html`<span>${f.ago(t.exitAt)}</span>` : ''}${reachR(t)}</div>
    <div class="end num ${signCls(t.R)}">${fin(t.R) ? f.r(t.R) : '—'}</div>
  </li>`);
  return html`<h2>صفقات الرافعة الوهمية</h2>
    <p class="fine">كل إشارة صالحة (متوسطة أو قوية) بتنفتح صفقة وهمية وبتنقاس على شموع 5 دقايق، بالرسوم. <span class="num">R</span> هي قديش خاطرت: <span class="num">+2R</span> يعني ربحت ضعف المخاطرة.</p>
    ${s.n ? html`<div class="tiles">
      ${tile('مسكّرة', s.n)}
      ${tile('ربحت', pct(s.winRate, s.n))}
      ${tile('المجموع', f.r(s.totalR || 0), (s.totalR || 0) >= 0 ? 'up' : 'down')}
      ${tile('أسوأ هبوط', f.r(-(s.maxDrawdownR || 0)), s.maxDrawdownR ? 'down' : '')}
    </div>` : noneYet}
    ${horizons(pp.horizons?.marks, (v) => html`وسطي <span class="num">${f.r(v.avgR)}</span>`)}
    ${fin(pp.horizons?.avgMfeR) && fin(pp.horizons?.avgMaeR) ? html`<p>الصفقة وسطياً وصلت لأعلى <b class="num long-t">${f.r(pp.horizons.avgMfeR)}</b> ونزلت لأدنى <b class="num short-t">${f.r(pp.horizons.avgMaeR)}</b>.</p>` : ''}
    ${runLine(pp.equity, { title: 'مجموع الربح صفقة بعد صفقة', unit: 'R' })}
    ${open.length ? html`<h3>مفتوحة هلق <span class="muted num">${open.length}</span></h3>${listing(open, 'perp-open', 'باقي المفتوحة')}` : ''}
    ${done.length ? html`<h3>آخر النتائج</h3>${listing(done, 'perp-done', 'نتائج أقدم')}` : ''}
    ${pp.board.some((b) => b.n) ? html`<h3>كل استراتيجية على الورق</h3><div class="tbl-wrap"><table class="tbl">
      <thead><tr><th scope="col">الاستراتيجية</th><th scope="col">صفقات</th><th scope="col">ربح</th><th scope="col">لكل صفقة</th><th scope="col">الحالة</th></tr></thead>
      <tbody>${pp.board.filter((b) => b.n).map((b) => html`<tr><td>${b.name}</td><td class="num">${b.n}</td><td class="num">${pct(b.winRate, b.n)}</td><td class="num ${b.expectancyR >= 0 ? 'long-t' : 'short-t'}">${f.r(b.expectancyR || 0)}</td><td>${b.status === 'paused' ? 'موقوفة' : b.status === 'off' ? 'مطفية' : 'شغّالة'}</td></tr>`)}</tbody>
    </table></div>` : ''}`;
}

// --- what the results taught -----------------------------------------------------------------------------

const LEARN_KINDS = [['meme', 'الميمز'], ['launch', 'الإطلاقات'], ['perp', 'الرافعة']];
const RESULTS = ['نتيجة واحدة', 'نتيجتين', 'نتائج', 'نتيجة'];

function weightsSection(learn) {
  if (!learn) return '';
  return html`<h2>شو تعلّم من النتائج</h2>
    <p class="fine">أوزان عوامل التقييم بتتحرك شوي شوي حسب اللي صار فعلاً: خطوة <span class="num">0.05</span> بالأكثر، مرتين باليوم. وكل تعديل بينفحص على آخر النتائج اللي ما شافها، وإذا ما نفع بيرجع لورا.</p>
    ${LEARN_KINDS.filter(([k]) => learn[k]).map(([k, ar]) => {
      const v = learn[k];
      const moved = movedWeights(v).slice(0, 6);
      const last = v.log?.[0];
      const w = v.wait;
      // How far along is the scarcest thing it waits for.
      const wait = w && v.needN ? Math.max(0, Math.min(1, w.n / v.needN, w.pos / v.needEach, (w.n - w.pos) / v.needEach)) * 100 : null;
      return html`<div class="learned"><h3>${ar}</h3>
        ${moved.length ? weightBars(moved.map(([key, w]) => ({ name: factorAr(k, key), w }))) : html`<p class="muted">الأوزان لسا الأصلية.</p>`}
        ${wait !== null ? html`<div class="learn-bar" role="img" aria-label="${Math.round(wait)}% من النتائج المطلوبة"><div style="inline-size:${wait.toFixed(1)}%"></div></div><p class="fine">${waitAr(v)}.</p>` : ''}
        ${last ? html`<p class="fine">آخر مراجعة ${f.ago(last.at)}: ${last.text} (${f.count(last.n, RESULTS)}، منها <span class="num">${last.pos}</span> ناجحة).</p>` : ''}
      </div>`;
    })}`;
}

function graduationSection(l) {
  if (!l) return '';
  const done = Math.min(100, (l.labelled / (l.needN || 3000)) * 100);
  const feat = (r) => html`<li><span>${r.label}</span><b class="num ${r.lift >= 1 ? 'long-t' : 'short-t'}">${r.lift.toFixed(2)}×</b><small class="num">${r.n}</small></li>`;
  return html`
    <h2>شو بيميّز الإطلاق الناجح</h2>
    <p class="fine">كل إطلاق بيشوفه السيرفر من أول دقيقة بيتسجّل بصفاته، وبعد 24 ساعة بيعرف إذا تخرّج من pump.fun أو لا. من هالسجل بيعدّل تقييم الرادار ±12 نقطة، بس بعد ما يجمع كفاية.</p>
    <div class="learn-bar" role="img" aria-label="التقدّم ${Math.round(done)}%"><div style="inline-size:${done.toFixed(1)}%"></div></div>
    <p><span class="num">${l.labelled}</span> إطلاق مصنّف (<span class="num">${l.graduated}</span> تخرّجت، المعدّل <span class="num">${l.baseRatePct.toFixed(2)}%</span>) · <span class="num">${l.pending}</span> بانتظار نتيجتها · ${l.ready ? html`<b class="long-t">شغّال ويعدّل التقييم</b>` : html`بيشتغل بعد <span class="num">${l.needN}</span> إطلاق و<span class="num">${l.needPos}</span> تخرّج`}</p>
    ${l.best?.length ? html`<h3>صفات بتزيد فرصة التخرّج</h3><ul class="lift-list">${l.best.map(feat)}</ul>` : ''}
    ${l.worst?.length ? html`<h3>صفات بتقلّلها</h3><ul class="lift-list">${l.worst.map(feat)}</ul>` : ''}`;
}

// --- the page ------------------------------------------------------------------------------------------------

// One sentence with the results so far, or that it is too early for one.
function soFar(paper) {
  const e = paper?.spot?.stats?.byTier?.enter;
  const p = paper?.perps?.stats;
  const parts = [];
  if (e?.n) parts.push(html`«مناسبة للدخول» ربحت <span class="num">${e.wins}</span> من <span class="num">${e.n}</span>${fin(e.avgPct) ? html` (متوسط <span class="num">${f.pct(e.avgPct, 0)}</span>)` : ''}`);
  if (p?.n) parts.push(html`والرافعة مجموعها <span class="num">${f.r(p.totalR || 0)}</span> من ${f.count(p.n, f.TRADES)}`);
  if (!parts.length) return html`<strong>لسا بكير على النتائج.</strong> أول الصفقات الوهمية عم تتجمّع، وكل شي بيطلع هون لحاله.`;
  const few = (e?.n || 0) < 10 && (p?.n || 0) < 10;
  return html`<strong>لهلق على الورق:</strong> ${parts.map((x, i) => html`${i ? '، ' : ''}${x}`)}.${few ? html` <span class="muted">العدد لسا قليل، لا تبني عليه.</span>` : ''}`;
}

function sourcesLine(q) {
  if (!Array.isArray(q) || !q.length) return '';
  const of = (st) => q.filter((x) => x.state === st);
  const names = (list) => list.map((x) => x.ar).join('، ');
  return html`<li>${dot(of('down').length ? 'bad' : of('shaky').length ? 'warn' : 'ok')}<a href="#/sources">مصادر البيانات</a>: <span class="num">${of('ok').length}</span> شغّالة${of('shaky').length ? `، متقطّعة: ${names(of('shaky'))}` : ''}${of('down').length ? `، واقفة: ${names(of('down'))}` : ''}</li>`;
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
  const old = Boolean(server.error);
  const radarOn = s.radar?.state === 'open';
  return html`
    <h1>السيرفر 24/7 <span class="h-sub">${old ? `آخر قراءة ${f.ago(server.at)}` : `محدّث ${f.ago(server.at)}`}</span></h1>
    <p class="brief small">${soFar(s.paper)}</p>
    ${old ? html`<p class="note">السيرفر ما عم يرد هلق، واللي تحت من آخر قراءة وصلتنا. <button class="btn small" data-act="server-retry">جرّب كمان مرة</button></p>` : ''}
    <ul class="srv">
      <li>${dot(old ? 'warn' : 'ok')}${old ? 'ما عم يرد هلق' : s.server?.startedAt ? `شغّال من ${f.duration(s.at - s.server.startedAt)}` : 'شغّال'}${s.server?.version ? html` <span class="muted">نسخة <span class="num">${s.server.version.slice(0, 7)}</span></span>` : ''}</li>
      <li>${dot(s.scans?.at ? 'ok' : 'warn')}${s.scans?.at ? html`آخر مسح ${f.ago(s.scans.at)}: <span class="num">${s.scans.perps}</span> سوق رافعة و<span class="num">${s.scans.memes}</span> ميم` : 'أول مسح لسا ما خلص'}</li>
      ${s.radar ? html`<li>${dot(radarOn ? 'ok' : 'warn')}${radarOn ? html`الرادار عم يسمع: <span class="num">${s.radar.hour}</span> إطلاق بآخر ساعة` : 'الرادار عم يرجع يتصل'}</li>` : html`<li>${dot('off')}الرادار مطفي</li>`}
      ${sourcesLine(s.quality)}
    </ul>
    ${s.server?.persistent ? '' : html`<p class="note">السيرفر بلا قرص ثابت: التعلّم والصفقات الوهمية بيضيعوا مع كل نشر جديد.</p>`}
    ${botSection(s.server?.telegram)}
    ${honestSection(s.outcomes)}
    ${s.paper?.spot ? spotSection(s.paper.spot) : ''}
    ${s.paper?.perps ? perpSection(s.paper.perps) : ''}
    ${weightsSection(s.outcomes?.learn)}
    ${graduationSection(s.learn)}
    <p class="fine">الصفقات هون وهمية بالكامل للتعلّم والقياس. السيرفر ما بيملك محفظة وما بينفّذ ولا صفقة.</p>
    ${disclaimer()}`;
}

export const actions = {
  'server-retry': () => loadServer({ maxAgeMs: 0 }),
  'cal-kind': (el) => { calKind = el.dataset.v; rerender(); },
};
export function mount() { watchServer(true); wireRuns(); }
export function unmount() { watchServer(false); }
