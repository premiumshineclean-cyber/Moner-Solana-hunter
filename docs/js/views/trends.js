// World trends, read by the watcher every ten minutes: stories suddenly
// everywhere with no coin named after them yet (before the launch), the first
// coins launched on one, and how each feed is doing.
import { html, extLink } from '../ui/dom.js';
import * as f from '../ui/format.js';
import { server, serverUrl, loadServer, watchServer } from '../data/server.js';
import { disclaimer } from '../ui/parts.js';

const SRC_AR = { gtrends: 'ترند جوجل', gnews: 'أخبار جوجل', reddit: 'ريديت', hn: 'Hacker News', wiki: 'ويكيبيديا', coingecko: 'CoinGecko', dexmetas: 'DexScreener' };
export const FEED_AR = {
  'gtrends-us': 'ترند جوجل أمريكا', 'gtrends-gb': 'ترند جوجل بريطانيا', 'gnews-top': 'أخبار جوجل', 'gnews-world': 'أخبار العالم', 'gnews-tech': 'أخبار التقنية',
  'reddit-popular': 'ريديت: الرائج', 'reddit-crypto': 'r/CryptoCurrency', 'reddit-memecoins': 'r/memecoins', hn: 'Hacker News', wiki: 'ويكيبيديا: الأكثر قراءة', coingecko: 'CoinGecko: الرائج', dexmetas: 'DexScreener: السرديات',
};

const chips = (sources) => html`<span class="src-chips">${(sources || []).map((s) => html`<span class="chip-s">${SRC_AR[s] || s}</span>`)}</span>`;

function preCard(p) {
  return html`<li class="pre-card">
    <div class="pre-head"><b class="pre-term">${p.term}</b>${p.fresh ? html`<span class="tag">جديد</span>` : ''}<small class="muted">ظهر ${f.ago(p.first)}</small></div>
    <p class="pre-why">ليش ممكن ينجح: صار بنفس الوقت على ${p.sources.length} ${p.sources.length === 1 ? 'مصدر' : 'مصادر'} (${p.whyAr}). الميمز بتنطلق عادة على الشي اللي الناس عم تحكي عنه هلق، وأول عملة نظيفة على ترند حقيقي بتاخد أكبر انتباه.</p>
    ${p.sample?.title ? html`<p class="pre-head-line">${p.sample.url ? extLink(p.sample.url, p.sample.title) : p.sample.title}</p>` : ''}
    ${p.exists?.length ? html`<p class="fine">في عملات بهالاسم على DexScreener: ${p.exists.map((x) => html`<a href="#/meme/${encodeURIComponent(x.mint || '')}"><span class="num">${x.symbol}</span></a>${Number.isFinite(x.ageH) ? html` (عمرها <span class="num">${Math.round(x.ageH)}</span>س)` : ''} `)}— انتبه من النسخ.</p>` : html`<p class="fine">ما لقينا عملة بهالاسم لسا. الرادار بيراقب، وأول 3 عملات بتنطلق عليه بيوصلك تنبيه فيها، بس افحصها قبل أي شراء.</p>`}
  </li>`;
}

export function render() {
  const s = server.snap;
  if (!serverUrl()) {
    return html`<h1>الترندات العالمية</h1><div class="empty"><p>الترندات بيقرأها السيرفر 24/7. اربطه من الإعدادات.</p><a class="btn primary" href="#/settings">افتح الإعدادات</a></div>`;
  }
  if (!s?.trends) {
    return html`<h1>الترندات العالمية</h1><div class="empty"><p>${server.busy ? 'عم يجيب الترندات…' : 'ما وصلتنا ترندات من السيرفر لسا.'}</p><button class="btn" data-act="trends-retry">جرّب كمان مرة</button></div>`;
  }
  const t = s.trends;
  const world = (t.hot || []).filter((h) => !h.crypto);
  const crypto = (t.hot || []).filter((h) => h.crypto);
  const before = (t.prelaunch || []).filter((p) => !p.launches);
  const riding = (t.prelaunch || []).filter((p) => p.launches);
  const maxHeat = Math.max(1, ...world.map((h) => Number(h.heat) || 0));
  return html`
    <h1>الترندات العالمية <span class="h-sub">${t.updatedAt ? `محدّثة ${f.ago(t.updatedAt)}` : ''}</span></h1>
    <p class="brief">السيرفر بيقرأ الأخبار والترندات كل 10 دقايق، وبيدوّر على كلمة أو اسم صار فجأة بكل مكان. أول ما تنطلق عملة على ترند منها، بيرفع تقييمها بالرادار وبيبعتلك.</p>
    ${t.warm ? '' : html`<p class="note">السيرفر لسا عم يتعلّم المستوى العادي للأخبار (أول ساعتين بعد التشغيل)، فالترندات الحالية أولية.</p>`}

    <h2>قبل الإطلاق: ترند بلا عملة لسا</h2>
    ${before.length ? html`<ul class="pre-list">${before.slice(0, 10).map(preCard)}</ul>` : html`<p class="muted">ولا ترند قوي بلا عملة هلق.</p>`}

    ${(t.alerts || []).length ? html`<h2>عملات انطلقت على ترند</h2><ul class="rows">${t.alerts.map((a) => html`<li><a class="row compact" href="#/launch/${encodeURIComponent(a.mint)}">
      <div class="name"><b>${a.symbol || a.name}</b><small>«${a.term}»</small></div>
      <div class="sub"><span>${a.rank === 1 ? 'أول عملة على الترند' : `العملة رقم ${a.rank}`}</span><span>${f.ago(a.at)}</span></div>
      <div class="end muted" aria-hidden="true">‹</div></a></li>`)}</ul>` : ''}

    <h2>الأسخن هلق</h2>
    ${world.length ? html`<ul class="hot-list">${world.slice(0, 15).map((h) => {
      const p = riding.find((x) => x.term === h.term);
      return html`<li>
        <div class="hot-top"><b>${h.term}</b>${p ? html`<small class="muted">${p.launches} عملة عليه</small>` : ''}</div>
        <span class="heat" aria-hidden="true"><i style="inline-size:${(((Number(h.heat) || 0) / maxHeat) * 100).toFixed(0)}%"></i></span>
        ${chips(h.sources)}
        ${h.sample?.title ? html`<small class="hot-line">${h.sample.url ? extLink(h.sample.url, h.sample.title) : h.sample.title}</small>` : ''}
      </li>`;
    })}</ul>` : html`<p class="muted">ما في ترند سخن هلق.</p>`}

    ${crypto.length ? html`<h2>سرديات الكريبتو الرائجة</h2>
      <p class="fine">هي عملات وفئات موجودة أصلاً وعم تنتشر. للمعرفة بس: عملة جديدة باسم وحدة منها غالباً نسخة.</p>
      <div class="src-chips">${crypto.slice(0, 12).map((h) => html`<span class="chip-s">${h.term}</span>`)}</div>` : ''}

    <h2>المصادر</h2>
    <ul class="feed-list">${Object.entries(t.feeds || {}).map(([id, v]) => html`<li class="${v.error ? 'bad' : 'ok'}">
      <span>${FEED_AR[id] || id}</span>
      <small class="num">${v.error ? (v.pausedUntil > Date.now() ? `متوقف لـ ${f.clock(v.pausedUntil)}` : 'فشل') : `${v.items} عنصر`}</small>
    </li>`)}</ul>
    <p class="fine">منقرأ بس مصادر عامة ومسموحة. تويتر/X ما إله واجهة قراءة مجانية، فما منقرأه ولا منلتف على حمايته.</p>
    ${disclaimer()}`;
}

export const actions = { 'trends-retry': () => loadServer({ maxAgeMs: 0 }) };
export function mount() { watchServer(true); }
export function unmount() { watchServer(false); }
