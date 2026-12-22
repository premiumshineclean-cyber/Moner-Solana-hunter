// World trends, read by the watcher every ten minutes. First the early signals:
// stories heating up with no coin on them yet, each answering three questions
// (hot? a coin soon? how sure?), and how past forecasts turned out. Then the
// coins that launched on a story, what is hottest, and how each feed is doing.
import { html, extLink } from '../ui/dom.js';
import * as f from '../ui/format.js';
import { server, serverUrl, loadServer, watchServer } from '../data/server.js';
import { SRC_AR } from '../engines/narratives.js';
import { KIND_AR } from '../engines/early.js';
import { disclaimer } from '../ui/parts.js';

export const FEED_AR = {
  'gtrends-us': 'ترند جوجل أمريكا', 'gtrends-gb': 'ترند جوجل بريطانيا', 'gtrends-ca': 'ترند جوجل كندا', 'gtrends-au': 'ترند جوجل أستراليا',
  bluesky: 'بلوسكاي: الرائج', mastodon: 'ماستودون: الوسوم الرائجة', kym: 'Know Your Meme',
  'gnews-top': 'أخبار جوجل', 'gnews-world': 'أخبار العالم', 'gnews-tech': 'أخبار التقنية',
  'reddit-popular': 'ريديت: الرائج', 'reddit-crypto': 'r/CryptoCurrency', 'reddit-memecoins': 'r/memecoins', hn: 'Hacker News', wiki: 'ويكيبيديا: الأكثر قراءة', coingecko: 'CoinGecko: الرائج', dexmetas: 'DexScreener: السرديات',
};

const TOPICS = ['موضوع واحد', 'موضوعين', 'مواضيع', 'موضوع'];
const FORECASTS = ['توقع واحد', 'توقعين', 'توقعات', 'توقع'];
const PLACES = ['مصدر واحد', 'مصدرين', 'مصادر', 'مصدر'];
const word = (map, key) => (Object.hasOwn(map, key) ? map[key] : '');
const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const chips = (sources) => html`<span class="src-chips">${(sources || []).map((s) => html`<span class="chip-s">${word(SRC_AR, s) || s}</span>`)}</span>`;
const headline = (s, cls) => (s?.title ? html`<p class="${cls}">${s.url ? extLink(s.url, s.title) : s.title}</p>` : '');
const coinLinks = (list, to) => list.filter((x) => x?.mint).map((x) => html`<a href="#/${to}/${encodeURIComponent(x.mint)}"><span class="num">${x.sym || x.symbol || `${x.mint.slice(0, 4)}…`}</span></a>`);
const joined = (list) => list.map((x, i) => html`${i ? '، ' : ''}${x}`);

// --- early signals ----------------------------------------------------------------------

const LEVEL = { strong: 'إشارة قوية', watch: 'للمراقبة', weak: 'ضعيفة' };
const DIR = { up: '↗ عم يطلع', flat: '→ ثابت', down: '↘ عم ينزل', new: 'توّه ظهر' };
const chance = (p) => (p >= 50 ? 'مرجّح' : p >= 25 ? 'ممكن' : 'ضعيف');

// How loud the story was at each reading, ten minutes apart.
function heatLine(hist) {
  if (!Array.isArray(hist) || hist.length < 4) return '';
  const top = Math.max(1, ...hist);
  return html`<span class="heat-line" aria-hidden="true" title="حرارة الموضوع بآخر ${f.duration(hist.length * 600_000)}">${hist.map((v) => html`<i style="block-size:${Math.max(8, (v / top) * 100).toFixed(0)}%"></i>`)}</span>`;
}

function soonGauge(x) {
  if (x.p) {
    return html`<div><dt>إطلاق قريب؟</dt><dd>${chance(x.p.h24)} <span class="num">${x.p.h24}%</span></dd><span class="bar boom" aria-hidden="true"><i style="inline-size:${x.p.h24}%"></i></span><small>خلال يوم</small></div>`;
  }
  const n = x.coins?.n || 0;
  return html`<div><dt>إطلاق قريب؟</dt><dd>${n ? 'صار' : 'ما منعرف'}</dd><span class="bar boom" aria-hidden="true"><i style="inline-size:${n ? 100 : 0}%"></i></span><small>${n ? f.count(n, f.COINS) : 'لسا بلا توقع'}</small></div>`;
}

function earlyCard(x) {
  const c = x.confidence || {};
  const on = coinLinks(x.coins?.first || [], 'launch');
  const old = coinLinks((x.older || []).slice(0, 3), 'meme');
  return html`<li class="pre-card early lv-${Object.hasOwn(LEVEL, x.level) ? x.level : 'watch'}">
    <div class="ea-top">
      <div class="ea-id"><b class="pre-term" dir="auto">${x.name || x.term}</b><small>${x.kindAr || word(KIND_AR, x.kind)} · ظهر ${f.ago(x.first)}</small></div>
      <div class="ea-side"><span class="ea-tag">${word(LEVEL, x.level)}</span>${heatLine(x.heat?.hist)}</div>
    </div>
    <dl class="gauges">
      <div><dt>ساخن؟</dt><dd>${x.heat?.ar} <span class="num">${x.heat?.score}</span></dd><span class="bar amber" aria-hidden="true"><i style="inline-size:${x.heat?.score || 0}%"></i></span><small>${word(DIR, x.heat?.dir)}</small></div>
      ${soonGauge(x)}
      <div><dt>قديش واثقين؟</dt><dd>${c.ar} <span class="num">${c.pct}%</span></dd><span class="bar" aria-hidden="true"><i style="inline-size:${c.pct || 0}%"></i></span><small>${c.basis ? `على ${f.count(c.basis, FORECASTS)}` : 'تقدير أولي'}</small></div>
    </dl>
    ${x.p ? html`<p class="ea-when">احتمال تنطلق عملة عليه: <b class="num">${x.p.h1}%</b> خلال ساعة، <b class="num">${x.p.h6}%</b> خلال 6 ساعات، <b class="num">${x.p.h24}%</b> خلال يوم.</p>` : ''}
    ${on.length ? html`<p class="ea-when">${x.coins.status === 'crowded' ? html`<b>صار زحمة:</b> ${f.count(x.coins.n, f.COINS)} عليه، وأغلبها نسخ. ` : ''}${x.coins.n === 1 ? 'العملة اللي انطلقت' : 'أول العملات'}: ${joined(on)}. افحصها قبل أي شراء.</p>` : ''}
    ${x.why?.length ? html`<ul class="ea-why">${x.why.map((w) => html`<li>${w}</li>`)}</ul>` : ''}
    ${headline(x.sample, 'pre-head-line')}
    ${old.length ? html`<p class="fine">في عملات أقدم بهالاسم: ${joined(old)}. انتبه من النسخ.</p>` : ''}
    ${x.p && x.tickers?.length ? html`<p class="fine">رموز متوقعة: ${joined(x.tickers.map((t) => html`<b class="num">${t}</b>`))}</p>` : ''}
    ${c.holds?.length ? html`<p class="gaps"><b>شو بيخفّض الثقة:</b> ${c.holds.join('، ')}.</p>` : ''}
  </li>`;
}

const weakRow = (x) => html`<li><span class="hot-top"><b dir="auto">${x.name || x.term}</b><small class="muted">${x.kindAr || word(KIND_AR, x.kind)} · ${x.heat?.ar} <span class="num">${x.heat?.score}</span></small></span><small class="hot-line">${x.p ? html`احتمال عملة خلال يوم <span class="num">${x.p.h24}%</span>` : `انطلقت عليه ${f.count(x.coins?.n || 0, f.COINS)}`}</small></li>`;

// What the cleaning took out, so an empty board can be believed.
function droppedLine(dropped) {
  const kinds = Object.entries(dropped || {}).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  if (!kinds.length) return '';
  const total = kinds.reduce((s, [, n]) => s + n, 0);
  return html`<p class="fine">شلنا ${f.count(total, TOPICS)} ما بيطلع منها ميم: ${joined(kinds.map(([k, n]) => html`${k === 'thin' ? 'كلمة عامة' : word(KIND_AR, k) || k} <span class="num">${n}</span>`))}.</p>`;
}

function earlySection(e) {
  const list = e.list || [];
  const strong = list.filter((x) => x.level === 'strong');
  const watch = list.filter((x) => x.level === 'watch');
  const weak = list.filter((x) => x.level === 'weak');
  return html`
    <p class="brief small">${strong.length
      ? html`<strong>${strong.length === 1 ? 'في إشارة مبكرة قوية وحدة هلق' : strong.length === 2 ? 'في إشارتين مبكرتين قويتين هلق' : `في ${strong.length} إشارات مبكرة قوية هلق`}.</strong> مواضيع عم تنتشر وعملتها لسا ما انطلقت أو توّها انطلقت.`
      : html`<strong>ما في إشارة مبكرة قوية هلق.</strong> ${watch.length ? `${f.count(watch.length, TOPICS)} للمراقبة بس، والانتظار كمان قرار.` : 'ولا موضوع عم يسخن بشكل بيستاهل. ارجع بعد شوي.'}`}</p>
    ${e.known === false ? html`<p class="note">السيرفر لسا عم يتعلّم المستوى العادي للأخبار (أول ساعتين بعد التشغيل)، فالإشارات هلق أولية وثقتها منخفضة.</p>` : ''}

    <h2>إشارات مبكرة: قبل ما تنطلق العملة</h2>
    ${strong.length || watch.length ? html`<ul class="pre-list">${[...strong, ...watch].slice(0, 10).map(earlyCard)}</ul>` : html`<p class="muted">القائمة فاضية هلق.</p>`}
    ${weak.length ? html`<details class="panel fold" data-k="early-weak"><summary>مواضيع ضعيفة الاحتمال <small><span class="num">${weak.length}</span></small></summary><ul class="hot-list">${weak.map(weakRow)}</ul></details>` : ''}
    ${droppedLine(e.dropped)}
    <p class="fine">لما تنطلق أول عملة على موضوع من هدول بيوصلك تنبيه على تيليجرام، وبيرتفع تقييمها بالرادار. لا تشتري عملة بس لأن اسمها ترند: افحصها أول.</p>`;
}

// Each forecast is checked a day later against every launch on pump.fun.
function recordSection(r) {
  if (!r) return '';
  if (!r.n) {
    return html`<h2>هل توقعاتنا بتصيب؟</h2><p class="muted">${r.open ? `${f.count(r.open, FORECASTS)} عم تنفحص هلق مقابل كل إطلاق على pump.fun.` : 'لسا ما انحسب ولا توقع.'} أول نتيجة بتطلع بعد 24 ساعة، ولحد وقتها النسب تقدير أولي.</p>`;
  }
  const lag = fin(r.medianLagMs) ? `، بالوسط بعد ${f.duration(r.medianLagMs)}` : '';
  const bands = (r.bands || []).filter((b) => b.n);
  return html`<h2>هل توقعاتنا بتصيب؟</h2>
    <p>من <b class="num">${r.n}</b> توقع كمّل يومه، <b class="num">${r.hit}</b> انطلقت عليهم عملة خلال 24 ساعة${lag}.</p>
    <div class="tbl-wrap"><table class="tbl">
      <thead><tr><th scope="col">قوة الموضوع</th><th scope="col">قدّرنا أول</th><th scope="col">صار فعلاً</th><th scope="col">النسبة هلق</th></tr></thead>
      <tbody>${bands.map((b) => html`<tr><td><span class="num">${b.from}–${b.to}</span></td><td class="num">${b.said}%</td><td class="num">${Math.round((b.hits / b.n) * 100)}% <span class="muted">(${b.hits}/${b.n})</span></td><td class="num"><b>${b.p24}%</b></td></tr>`)}</tbody>
    </table></div>
    <p class="fine">النسبة اللي منعطيك ياها بتتعدّل مع كل نتيجة جديدة، فبتصير أصدق مع الوقت.</p>`;
}

// A server from before the early signals still names the stories with no coin.
function oldCard(p) {
  return html`<li class="pre-card">
    <div class="ea-top"><div class="ea-id"><b class="pre-term" dir="auto">${p.term}</b><small>ظهر ${f.ago(p.first)}</small></div></div>
    <p class="ea-when">صار بنفس الوقت على ${f.count((p.sources || []).length, PLACES)}: ${p.whyAr}. لسا بلا عملة.</p>
    ${headline(p.sample, 'pre-head-line')}
  </li>`;
}
const oldSection = (list) => html`<h2>قبل الإطلاق: ترند بلا عملة لسا</h2>
  ${list.length ? html`<ul class="pre-list">${list.slice(0, 10).map(oldCard)}</ul>` : html`<p class="muted">ولا ترند قوي بلا عملة هلق.</p>`}`;

// --- the rest ------------------------------------------------------------------------------

function feedsSection(feeds) {
  const list = Object.entries(feeds || {});
  if (!list.length) return '';
  const bad = list.filter(([, v]) => v.error);
  return html`<details class="panel fold" data-k="feeds">
    <summary>مصادر الأخبار <small class="${bad.length ? 'warn-t' : ''}">${bad.length ? html`<span class="num">${bad.length}</span> واقفة من <span class="num">${list.length}</span>` : html`كلها شغّالة <span class="num">${list.length}</span>`}</small></summary>
    <ul class="feed-list">${list.sort((a, b) => Boolean(b[1].error) - Boolean(a[1].error)).map(([id, v]) => html`<li class="${v.error ? 'bad' : 'ok'}">
      <span>${word(FEED_AR, id) || id}</span>
      <small>${v.error ? (v.pausedUntil > Date.now() ? html`✕ ما رد، منجرّب ${f.clock(v.pausedUntil)}` : '✕ ما رد') : html`✓ <span class="num">${v.items}</span> عنصر`}</small>
    </li>`)}</ul>
    <p class="fine">منقرأ بس مصادر عامة ومسموحة. تويتر/X ما إله واجهة قراءة مجانية، فما منقرأه ولا منلتف على حمايته.</p>
  </details>`;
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
  const maxHeat = Math.max(1, ...world.map((h) => Number(h.heat) || 0));
  return html`
    <h1>الترندات العالمية <span class="h-sub">${t.updatedAt ? `محدّثة ${f.ago(t.updatedAt)}` : ''}</span></h1>
    ${t.early ? earlySection(t.early) : oldSection((t.prelaunch || []).filter((p) => !p.launches))}

    ${(t.alerts || []).length ? html`<h2>عملات انطلقت على ترند</h2><ul class="rows">${t.alerts.map((a) => html`<li><a class="row compact" href="#/launch/${encodeURIComponent(a.mint)}">
      <div class="name"><b>${a.symbol || a.name}</b><small>«${a.term}»</small></div>
      <div class="sub"><span>${a.rank === 1 ? 'أول عملة على الترند' : `العملة رقم ${a.rank}`}</span><span>${f.ago(a.at)}</span></div>
      <div class="end muted" aria-hidden="true">‹</div></a></li>`)}</ul>` : ''}

    ${recordSection(t.early?.record)}

    <h2>الأسخن هلق</h2>
    ${world.length ? html`<ul class="hot-list">${world.slice(0, 12).map((h) => html`<li>
        <div class="hot-top"><b dir="auto">${h.term}</b>${Number.isFinite(h.launches) ? html`<small class="muted">${h.launches ? `${f.count(h.launches, f.COINS)} عليه` : 'بلا عملة'}</small>` : ''}</div>
        <span class="heat" aria-hidden="true"><i style="inline-size:${(((Number(h.heat) || 0) / maxHeat) * 100).toFixed(0)}%"></i></span>
        ${chips(h.sources)}
        ${headline(h.sample, 'hot-line')}
      </li>`)}</ul>` : html`<p class="muted">ما في ترند سخن هلق.</p>`}

    ${crypto.length ? html`<h2>سرديات الكريبتو الرائجة</h2>
      <p class="fine">هي عملات وفئات موجودة أصلاً وعم تنتشر. للمعرفة بس: عملة جديدة باسم وحدة منها غالباً نسخة.</p>
      <div class="src-chips">${crypto.slice(0, 12).map((h) => html`<span class="chip-s">${h.term}</span>`)}</div>` : ''}

    ${feedsSection(t.feeds)}
    ${disclaimer()}`;
}

export const actions = { 'trends-retry': () => loadServer({ maxAgeMs: 0 }) };
export function mount() { watchServer(true); }
export function unmount() { watchServer(false); }
