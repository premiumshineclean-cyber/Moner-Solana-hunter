// The hunt: one button that scans everything, ranks every trade on one scale
// and puts the best one first, with why it beats the next, its plan and the
// leverage table for Phantom. Picks come from this phone's newest scan or from
// the watcher on Railway, whichever scanned last.
import { html } from '../ui/dom.js';
import * as f from '../ui/format.js';
import { state, refreshAll } from '../state.js';
import { db } from '../store.js';
import { radar } from '../radarRuntime.js';
import { buildPicks, comparePicks, PICK_STRONG } from '../engines/picks.js';
import { nextAction } from '../engines/nextAction.js';
import { strategyById } from '../ta/strategies.js';
import { server, serverUrl, loadServer, watchServer } from '../data/server.js';
import { progressLine, disclaimer, sidePill, stamp } from '../ui/parts.js';
import { briefing, marketLine, liqDist } from './home.js';

const KIND_AR = { perp: 'صفقة رافعة', launch: 'إطلاق جديد', meme: 'ميم كوين' };
export const LEV_AR = { safe: 'آمنة', tight: 'ضيّقة', 'liq-first': 'بتتصفّى قبل الوقف', unavailable: 'مش متاحة' };

function localPicks() {
  const perps = state.perps?.results || [];
  const memes = state.memes?.rows || [];
  const launches = db.settings.radarLive ? radar.list('all') : [];
  if (!perps.length && !memes.length) return null;
  const board = server.snap?.paper?.perps?.board || [];
  const paperByStrategy = Object.fromEntries(board.map((b) => [b.id, { n: b.n, expectancyR: b.expectancyR }]));
  const r = buildPicks({ perps, memes, launches, now: Date.now(), paperByStrategy, settings: db.settings });
  return { source: 'phone', at: Math.max(state.perps?.at || 0, state.memes?.at || 0), list: r.picks, compare: r.picks.length > 1 ? comparePicks(r.picks[0], r.picks[1]) : [] };
}

// The snapshot comes from outside the app: only well-formed picks, in-app links
// and numeric scores get through.
const hashHref = (h) => (typeof h === 'string' && /^#\/[\w\-./%]*$/.test(h) ? h : '#/');
const okPick = (p) => p && KIND_AR[p.kind] && Array.isArray(p.parts) && Number.isFinite(Number(p.score));

export function serverPicksOf(snap) {
  const p = snap?.picks;
  if (!Array.isArray(p?.list)) return null;
  const list = p.list.filter(okPick).map((x) => ({ ...x, score: Math.round(Number(x.score)), href: hashHref(x.href) }));
  return { source: 'server', at: Number(snap.scans?.at || p.at) || 0, list, compare: Array.isArray(p.compare) ? p.compare.filter((c) => typeof c === 'string') : [] };
}
const serverPicks = () => serverPicksOf(server.snap);

// The newer scan wins; the phone's own scan, just made, usually is.
export function choosePicks(local, remote) {
  if (!local) return remote;
  if (!remote) return local;
  return remote.at > local.at ? remote : local;
}

const strategyName = (p) => p.strategyName || strategyById(p.strategy)?.name || p.strategy || '';

function scoreRing(score) {
  const C = 2 * Math.PI * 26;
  const on = (Math.max(0, Math.min(100, score)) / 100) * C;
  const band = score >= 70 ? 'hi' : score >= 50 ? 'mid' : 'lo';
  return html`<div class="score-ring ${band}" role="img" aria-label="التقييم ${score} من 100">
    <svg viewBox="0 0 64 64" aria-hidden="true"><circle class="sr-track" cx="32" cy="32" r="26"></circle><circle class="sr-val" cx="32" cy="32" r="26" stroke-dasharray="${on.toFixed(1)} ${C.toFixed(1)}"></circle></svg>
    <b class="num">${score}</b><small>/100</small>
  </div>`;
}

export function levTable(lev, plan) {
  if (!lev?.rows?.length) return '';
  const best = lev.rows.filter((r) => r.status === 'safe').map((r) => r.lev).pop();
  return html`
    <table class="lev-table">
      <caption>الرافعة على Phantom Perps · أقصى رافعة لهالسوق <span class="num">${f.lev(lev.maxLeverage)}</span></caption>
      <thead><tr><th scope="col">الرافعة</th><th scope="col">الهامش</th><th scope="col">التصفية</th><th scope="col">الحالة</th></tr></thead>
      <tbody>${lev.rows.map((r) => (r.status === 'unavailable'
        ? html`<tr class="lev-off"><th scope="row" class="num">${r.lev}×</th><td colspan="2" class="muted">أعلى من أقصى رافعة للسوق</td><td><span class="lev-badge unavailable">${LEV_AR.unavailable}</span></td></tr>`
        : html`<tr class="lev-${r.status}"><th scope="row" class="num">${r.lev}×</th><td class="num">${f.money(r.margin)}</td><td><span class="num">${f.price(r.liq)}</span> <small class="num">(${r.liqPct.toFixed(1)}%)</small></td><td><span class="lev-badge ${r.status}">${LEV_AR[r.status]}</span></td></tr>`))}</tbody>
    </table>
    <p class="fine">الحجم محسوب من مخاطرتك: الخسارة عند الوقف <span class="num">${f.money(lev.rows.find((r) => r.riskUsd)?.riskUsd ?? 0)}</span> بكل رافعة. الرافعة بتغيّر الهامش وبُعد التصفية بس.
      ${best ? html`الأعلى الآمنة بالجدول <b class="num">${best}×</b>` : html`<b>ولا وحدة من الرافعات بالجدول آمنة لهالوقف</b>`}${plan?.safeLeverage ? html`، والدقيقة لهالخطة <b class="num">${f.lev(plan.safeLeverage)}</b>` : ''}.</p>`;
}

function planBlock(p) {
  if (p.kind === 'perp' && p.plan) {
    const pl = p.plan;
    return html`<dl class="hb-plan">
      <div><dt>الدخول</dt><dd class="num">${f.price(pl.entry)}</dd>${Number.isFinite(pl.limitEntry) ? html`<small>أو أمر محدد <span class="num">${f.price(pl.limitEntry)}</span></small>` : ''}</div>
      <div><dt>الوقف</dt><dd class="num short-t">${f.price(pl.stop)}</dd><small class="num">${(-pl.stopPct).toFixed(2)}%</small></div>
      <div><dt>الهدف</dt><dd class="num long-t">${f.price(pl.target)}</dd><small>العائد/المخاطرة <span class="num">${Number.isFinite(pl.rrNet) ? pl.rrNet.toFixed(1) : '—'}</span></small></div>
    </dl>`;
  }
  if (p.kind === 'meme' && p.plan) {
    const pl = p.plan;
    return html`<dl class="hb-plan">
      <div><dt>منطقة الدخول</dt><dd class="num">${pl.zone ? `${f.price(pl.zone.lo)}–${f.price(pl.zone.hi)}` : f.price(pl.entry)}</dd><small>${pl.stageText || ''}</small></div>
      <div><dt>الوقف</dt><dd class="num short-t">${f.price(pl.stop)}</dd><small class="num">−${Math.round(pl.slPct || 0)}%</small></div>
      <div><dt>الخروج</dt><dd>عند 2x بيع النص</dd><small>والباقي على درجات</small></div>
    </dl>`;
  }
  if (p.kind === 'launch') {
    return html`<ul class="hb-rules">
      <li>ادخل بحجم صغير بس إذا الفحص نظيف، وما تشتري الشمعة الخضراء.</li>
      <li>عند 2x بيع النص (اسحب رأس مالك)، ووقف الخسارة بين −15% و−35%.</li>
      <li>إذا باع المطوّر أو المحافظ الكبيرة: اطلع 100% فوراً.</li>
    </ul>`;
  }
  return '';
}

function bestCard(p, source, at) {
  const good = p.parts.filter((x) => x.pts > 0).sort((a, b) => b.pts - a.pts);
  const weak = p.parts.filter((x) => x.pts < 0).sort((a, b) => a.pts - b.pts);
  const sub = p.kind === 'perp' ? `${KIND_AR.perp} · ${strategyName(p)}` : KIND_AR[p.kind];
  const strong = p.score >= PICK_STRONG;
  return html`<article class="hunt-best kind-${p.kind}${strong ? '' : ' weak'}" aria-labelledby="hb-title">
    ${strong ? '' : html`<p class="note hb-weak-note">ولا صفقة قوية هلق. هي الأقل ضعفاً (${p.score}/100)، فالانتظار كمان قرار.</p>`}
    <header class="hb-head">
      <div class="hb-title">
        <span class="hb-rank">${strong ? 'الأفضل هلق' : 'الأعلى تقييماً'} <span class="src-chip">${source === 'server' ? 'من السيرفر' : 'من جهازك'} · ${f.ago(at)}</span></span>
        <h2 id="hb-title"><b>${p.title}</b>${p.side ? sidePill(p.side) : ''}${p.quality ? stamp(p.quality) : ''}</h2>
        <span class="hb-kind">${sub}</span>
      </div>
      ${scoreRing(p.score)}
    </header>
    ${good.length ? html`<h3 class="hb-h">ليش هي</h3><ul class="hb-why">${good.slice(0, 5).map((x) => html`<li>${x.label}</li>`)}</ul>` : ''}
    ${weak.length ? html`<h3 class="hb-h">انتبه</h3><ul class="hb-weak">${weak.slice(0, 3).map((x) => html`<li>${x.label}</li>`)}</ul>` : ''}
    ${p.trend?.term ? html`<p class="hb-note">🌍 على ترند عالمي: «${p.trend.term}»</p>` : ''}
    ${planBlock(p)}
    ${p.kind === 'perp' ? levTable(p.lev, p.plan) : ''}
    <a class="btn primary hb-go" href="${p.href}">افتح الخطة الكاملة</a>
  </article>`;
}

function pickRow(p, i, best) {
  const top = p.parts.filter((x) => x.pts > 0).sort((a, b) => b.pts - a.pts)[0];
  const weak = p.parts.filter((x) => x.pts < 0).sort((a, b) => a.pts - b.pts)[0];
  return html`<li><a class="pick-row" href="${p.href}">
    <span class="pr-rank num">${i + 1}</span>
    <span class="pr-main">
      <span class="pr-name"><b>${p.title}</b><small>${KIND_AR[p.kind]}${p.side ? ` · ${f.SIDE_AR[p.side]}` : ''}</small></span>
      ${top ? html`<span class="pr-why">${top.label}</span>` : ''}
      ${weak ? html`<span class="pr-weak">أضعف من ${best.title}: ${weak.label}</span>` : ''}
    </span>
    <span class="pr-score"><b class="num">${p.score}</b><span class="pr-bar" aria-hidden="true"><i style="inline-size:${Math.max(4, p.score)}%"></i></span></span>
  </a></li>`;
}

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
  return html`<a class="note danger hunt-danger" href="#/positions" role="alert">⚠️ مركز ${a.coin} قريب من التصفية: يبعد <span class="num">${a.liqDistPct.toFixed(2)}%</span>. افتحه هلق.</a>`;
}

function links() {
  const s = server.snap;
  const pre = (s?.trends?.prelaunch || []).filter((p) => !p.launches).length;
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
  const chosen = choosePicks(localPicks(), serverPicks());
  const list = chosen?.list || [];
  const best = list[0];
  const at = Math.max(state.perps?.at || 0, state.memes?.at || 0);
  return html`
    <h1 class="sr-only">الصيد</h1>
    ${dangerBanner(results)}
    <section class="hunt-hero">
      <button class="hunt-btn" type="button" data-act="hunt" data-busy="${busy ? 'true' : 'false'}" aria-busy="${busy ? 'true' : 'false'}" aria-describedby="hunt-status">
        <span class="hunt-rings" aria-hidden="true"></span>
        <span class="hunt-sweep" aria-hidden="true"></span>
        <b>${busy ? 'عم يصطاد' : 'اصطاد'}</b>
        <small>${first && !busy ? 'ابدأ أول فحص' : 'أقوى صفقة هلق'}</small>
      </button>
      <p id="hunt-status" class="hunt-status">${at ? `آخر فحص بجهازك ${f.ago(at)}` : 'ما فحصت من جهازك لسا'} · ${serverLine()}</p>
    </section>
    ${busy ? progressLine(state.progress) : ''}
    ${first && !busy && !best ? html`<p class="brief">الكبسة بتفحص أسواق Phantom Perps (بيتكوين وأكبر 20 عملة) وعملات الميم الجديدة، وبتختبر كل استراتيجية على تاريخ كل سوق، وبترتّب كل الصفقات من الأقوى للأضعف مع السبب.</p>` : html`
      <p class="brief">${briefing() || 'جاري تجهيز ملخص السوق…'}</p>
      <div class="brief-meta">${marketLine()}</div>`}
    ${best ? html`
      ${bestCard(best, chosen.source, chosen.at)}
      ${chosen.compare.length ? html`<section class="hunt-compare" aria-label="ليش الأولى أفضل">
        <h3>ليش ${best.title} قبل ${list[1].title}</h3>
        <ul>${chosen.compare.map((x) => html`<li>${x}</li>`)}</ul>
      </section>` : ''}
      ${list.length > 1 ? html`<h2 class="hunt-h2">الترتيب الكامل <small class="muted">${list.length} صفقة</small></h2>
        <ol class="pick-list">${list.slice(1, 12).map((p, i) => pickRow(p, i + 1, best))}</ol>` : ''}` : (!first && !busy ? html`
      <div class="empty hunt-empty">
        <p><b>ما في صفقة بتستاهل هلق.</b> لا إشارة رافعة مجرّبة على سوقها، ولا إطلاق نظيف بأول نص ساعة، ولا ميم بمنطقة دخول.</p>
        <p class="muted">الانتظار كمان قرار. السيرفر بيضل يراقب وبيبعتلك أول ما يطلع شي.</p>
      </div>` : '')}
    ${links()}
    ${disclaimer()}`;
}

export const actions = {
  hunt: async () => {
    if (state.perpsBusy || state.memesBusy) return;
    loadServer({ maxAgeMs: 0 });
    await refreshAll();
  },
};

export function mount() { watchServer(true); }
export function unmount() { watchServer(false); }
