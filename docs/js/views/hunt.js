// The hunt: one button that scans everything, ranks every trade on one scale and
// puts the best one first as a ticket: what to do, how sure that is, where to get
// in and out, why, and the leverage table for Phantom. Picks come from this
// phone's newest scan or from the watcher on Railway, whichever scanned last.
import { html } from '../ui/dom.js';
import * as f from '../ui/format.js';
import { state, refreshAll, market } from '../state.js';
import { db } from '../store.js';
import { ENTER_MIN, verdictKey } from '../engines/score.js';
import { KIND_AR, bestPicks, serverPicksOf, choosePicks } from '../phonePicks.js';
import { nextAction } from '../engines/nextAction.js';
import { strategyById } from '../ta/strategies.js';
import { server, serverUrl, loadServer, watchServer } from '../data/server.js';
import { progressLine, disclaimer, sidePill, stamp } from '../ui/parts.js';
import { ring, scorePill, verdictStrip, gauges, reasons, ceilings, gaps, oddsLine, factorsTable, levels, levTable } from '../ui/judge.js';
import { briefing, marketLine, liqDist } from './home.js';

export { serverPicksOf, choosePicks };

const strategyName = (p) => p.strategyName || strategyById(p.strategy)?.name || p.strategy || '';

const LAUNCH_RULES = html`<ul class="reasons">
  <li>ادخل بحجم صغير بس إذا الفحص نظيف، وما تشتري الشمعة الخضراء.</li>
  <li>عند 2x بيع النص (اسحب رأس مالك)، ووقف الخسارة بين −15% و−35%.</li>
  <li>إذا باع المطوّر أو المحافظ الكبيرة: اطلع 100% فوراً.</li>
</ul>`;

function bestCard(p, source, at) {
  const strong = p.score >= ENTER_MIN;
  return html`<article class="hunt-best v-${verdictKey(p)}" aria-labelledby="hb-title">
    ${strong ? '' : html`<p class="hb-none"><b>ولا صفقة قوية هلق.</b> هي الأقل ضعفاً (${p.score}/100)، فالانتظار كمان قرار.</p>`}
    <header class="hb-head">
      <div class="hb-id">
        <span class="hb-rank">${strong ? 'الأفضل هلق' : 'الأعلى تقييماً'} <span class="src-chip">${source === 'server' ? 'من السيرفر' : 'من جهازك'} · ${f.ago(at)}</span></span>
        <h2 id="hb-title"><b>${p.title}</b>${p.side ? sidePill(p.side) : ''}</h2>
        <span class="hb-kind">${KIND_AR[p.kind]}${p.kind === 'perp' && strategyName(p) ? ` · ${strategyName(p)}` : ''}${p.quality ? stamp(p.quality) : ''}</span>
      </div>
      ${ring(p)}
    </header>
    ${verdictStrip(p)}
    ${gauges(p)}
    <div class="perf" aria-hidden="true"></div>
    <div class="hb-body">
      ${levels(p)}
      ${p.kind === 'launch' ? LAUNCH_RULES : ''}
      ${p.trend?.term ? html`<p class="hb-trend">على ترند عالمي: «${p.trend.term}»</p>` : ''}
      ${oddsLine(p)}
      ${reasons(p)}
      ${ceilings(p)}
      ${gaps(p)}
      ${p.kind === 'perp' ? levTable(p.lev, p.plan) : ''}
      <a class="btn primary hb-go" href="${p.href}">افتح الخطة الكاملة</a>
      ${factorsTable(p)}
    </div>
  </article>`;
}

// One line a ranked trade has to say: why it could be taken, or what it lacks.
function rowLine(p) {
  const top = p.parts.filter((x) => x.pts > 0 && x.label).sort((a, b) => b.pts - a.pts)[0];
  const weak = p.parts.filter((x) => x.pts < 0 && x.label).sort((a, b) => a.pts - b.pts)[0];
  if (verdictKey(p) === 'enter') return top ? html`<span class="pr-why">${top.label}</span>` : '';
  const why = p.verdict?.why?.[0] || weak?.label;
  return why ? html`<span class="pr-why lack">${why}</span>` : '';
}

const pickRow = (p, i) => html`<li><a class="pick-row" href="${p.href}">
  <span class="pr-rank num">${i + 1}</span>
  <span class="pr-main">
    <span class="pr-name"><b>${p.title}</b><small>${KIND_AR[p.kind]}${p.side ? ` · ${f.SIDE_AR[p.side]}` : ''}</small></span>
    ${rowLine(p)}
  </span>
  ${scorePill(p)}
</a></li>`;

function serverLine() {
  if (!serverUrl()) return html`<span>السيرفر مش مربوط · <a href="#/settings">ضيف عنوانه</a></span>`;
  const s = server.snap;
  if (!s) return html`<span>${server.busy ? 'عم يتصل بالسيرفر…' : `السيرفر ما ردّ${server.error && server.error !== 'no-url' ? `: ${server.error}` : ''}`}</span>`;
  const r = s.radar;
  return html`<span><span class="dot-ok" aria-hidden="true"></span>السيرفر شغّال 24/7${r ? html` · <span class="num">${r.hour}</span> إطلاق بآخر ساعة` : ''}${server.error ? ' · آخر رد قديم' : ''}</span>`;
}

function dangerBanner(results) {
  const a = nextAction({
    positions: (state.positions?.positions || []).map((p) => ({ coin: p.coin, side: p.side, liqDistPct: liqDist(p, results) })),
    liqAlertPct: db.settings.liqAlertPct,
  });
  if (a.kind !== 'position') return '';
  return html`<a class="note danger hunt-danger" href="#/positions" role="alert">مركز ${a.coin} قريب من التصفية: يبعد <span class="num">${a.liqDistPct.toFixed(2)}%</span>. افتحه هلق.</a>`;
}

// The ranked trades on the sonar: the stronger one is, the nearer the middle.
// A picture of the list below it, so it is hidden from screen readers.
const TURN = 137.5; // degrees between two blips: they never line up
function blips(list) {
  return list.slice(0, 8).map((p, i) => {
    const r = 47 - (Math.max(0, Math.min(100, p.score)) / 100) * 16;
    const a = ((i * TURN + 40) * Math.PI) / 180;
    return html`<i class="blip v-${verdictKey(p)}" style="left:${(50 + r * Math.sin(a)).toFixed(1)}%;top:${(50 - r * Math.cos(a)).toFixed(1)}%"></i>`;
  });
}

const LEVEL_ICON = { on: '▲', neutral: '●', off: '▼' };
function marketStrip(m) {
  if (!m) return '';
  return html`<button class="mstrip mk-${m.level}" type="button" data-act="to-market"><b><span aria-hidden="true">${LEVEL_ICON[m.level]}</span> ${m.ar}</b><span class="ms-why">${m.parts?.[0]?.text || ''}</span></button>`;
}

function marketSection(m, first) {
  if (first) return '';
  return html`<section id="market" class="market">
    <h2>السوق العام</h2>
    <p class="brief small">${briefing() || 'جاري تجهيز ملخص السوق…'}</p>
    <div class="brief-meta">${marketLine()}</div>
    ${m?.parts?.length ? html`<ul class="why market-parts">${m.parts.map((x) => html`<li><span class="pt num ${x.pts < 0 ? 'down' : x.pts > 0 ? 'up' : ''}">${x.pts > 0 ? '+' : x.pts < 0 ? '−' : ''}${Math.abs(Math.round(x.pts))}</span><span>${x.text}</span></li>`)}</ul>
      <p class="fine">المجموع <span class="num">${m.score > 0 ? '+' : ''}${Math.round(m.score)}</span> من ±100. بيدخل بتقييم كل صفقة: سوق نازل بيخفّض درجات الشراء.</p>` : ''}
  </section>`;
}

function links() {
  const s = server.snap;
  const early = s?.trends?.early?.list;
  const pre = early ? early.filter((x) => x.coins?.status === 'none' && x.level !== 'weak').length : (s?.trends?.prelaunch || []).filter((p) => !p.launches).length;
  const hot = (s?.trends?.hot || []).filter((h) => !h.crypto).length;
  const sp = s?.paper?.spot?.stats;
  return html`<nav class="hunt-links" aria-label="أقسام الصيد">
    <a href="#/trends"><b>الترندات العالمية</b><span>${s ? `${hot} ترند سخن · ${pre} بدون عملة لسا` : 'أخبار العالم قبل ما تصير عملة'}</span></a>
    <a href="#/live"><b>السيرفر والصفقات الوهمية</b><span>${sp ? `${sp.open} مفتوحة · ${sp.n} مسكّرة · التعلّم ${s.learn?.labelled ?? 0}` : 'شو ربح وشو خسر وهو شغّال لحاله'}</span></a>
    <a href="#/overview"><b>اللوحة الكاملة</b><span>مراكزك وكل الإشارات والميمز</span></a>
  </nav>`;
}

export function render() {
  const busy = state.perpsBusy || state.memesBusy;
  const first = !state.perps && !state.memes;
  const results = state.perps?.results || [];
  const chosen = bestPicks();
  const list = chosen?.list || [];
  const best = list[0];
  const at = Math.max(state.perps?.at || 0, state.memes?.at || 0);
  const m = market();
  return html`
    <h1 class="sr-only">الصيد</h1>
    ${dangerBanner(results)}
    <section class="hunt-hero">
      <button class="hunt-btn" type="button" data-act="hunt" data-busy="${busy ? 'true' : 'false'}" aria-busy="${busy ? 'true' : 'false'}" aria-describedby="hunt-status">
        <span class="hunt-rings" aria-hidden="true"></span>
        <span class="hunt-sweep" aria-hidden="true"></span>
        <span class="hunt-blips" aria-hidden="true">${busy ? '' : blips(list)}</span>
        <span class="hunt-core"><b>${busy ? 'عم يصطاد' : 'اصطاد'}</b><small>${first && !busy ? 'ابدأ أول فحص' : 'أقوى صفقة هلق'}</small></span>
      </button>
      <p id="hunt-status" class="hunt-status">${at ? `آخر فحص بجهازك ${f.ago(at)}` : 'ما فحصت من جهازك لسا'} · ${serverLine()}</p>
    </section>
    ${busy ? progressLine(state.progress) : ''}
    ${marketStrip(m)}
    ${first && !busy && !best ? html`<p class="brief small">الكبسة بتفحص أسواق Phantom Perps (بيتكوين وأكبر 20 عملة) وعملات الميم الجديدة، وبتختبر كل استراتيجية على تاريخ كل سوق، وبترتّب كل الصفقات من الأقوى للأضعف مع السبب.</p>` : ''}
    ${best ? html`
      ${bestCard(best, chosen.source, chosen.at)}
      ${chosen.compare.length ? html`<section class="hunt-compare" aria-label="ليش الأولى أفضل">
        <h3>ليش ${best.title} قبل ${list[1].title}</h3>
        <ul>${chosen.compare.map((x) => html`<li>${x}</li>`)}</ul>
      </section>` : ''}
      ${list.length > 1 ? html`<h2 class="hunt-h2">الترتيب الكامل <small class="muted">${list.length} صفقة</small></h2>
        <ol class="pick-list">${list.slice(1, 12).map((p, i) => pickRow(p, i + 1))}</ol>` : ''}` : (!first && !busy ? html`
      <div class="empty hunt-empty">
        <p><b>ما في صفقة بتستاهل هلق.</b> لا إشارة رافعة مجرّبة على سوقها، ولا إطلاق نظيف بأول نص ساعة، ولا ميم بمنطقة دخول.</p>
        <p class="muted">الانتظار كمان قرار. السيرفر بيضل يراقب وبيبعتلك أول ما يطلع شي.</p>
      </div>` : '')}
    ${marketSection(m, first)}
    ${links()}
    ${disclaimer()}`;
}

export const actions = {
  hunt: async () => {
    if (state.perpsBusy || state.memesBusy) return;
    loadServer({ maxAgeMs: 0 });
    await refreshAll();
  },
  'to-market': () => document.getElementById('market')?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }),
};

export function mount() { watchServer(true); }
export function unmount() { watchServer(false); }
