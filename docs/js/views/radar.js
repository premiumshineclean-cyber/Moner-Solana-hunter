// "رادار الإطلاقات": every new pump.fun token as it is created, judged and
// filtered, with project news from DexScreener and the user's own watch lists.
import { html, toast } from '../ui/dom.js';
import * as f from '../ui/format.js';
import { db, setSettings } from '../store.js';
import { radar, syncRadar } from '../radarRuntime.js';
import { STAGE_AR, shortAddr, isAddress } from '../engines/radar.js';
import { rerender } from '../ui/bus.js';
import { disclaimer } from '../ui/parts.js';

let filter = 'promising';
let showRaw = false;
const FILTERS = [['promising', 'الواعدة'], ['all', 'الكل'], ['graduating', 'قرب التخرج'], ['migrated', 'تخرجت'], ['mine', 'قائمتي']];
const STATE_AR = { idle: 'متوقف', connecting: 'عم يتصل بالبث…', open: 'متصل بالبث مباشرة', waiting: 'انقطع البث، رح يرجع يتصل', closed: 'متوقف' };
const EMPTY = {
  promising: 'لسا ما في إطلاق واعد. الرادار بيفحص كل عملة جديدة، وأغلبها بيسقط بالفحص: هذا طبيعي، وهو الهدف.',
  all: 'لسا ما وصل شي من البث.',
  graduating: 'ما في عملة قرب التخرج هلق.',
  migrated: 'ما تخرجت عملة من وقت ما فتحت الرادار.',
  mine: 'ما في شي من قائمتك. ضيف كلمات أو مطوّرين أو محافظ من «قائمتي والتنبيهات».',
};

const linkLabel = (x) => (/twitter|x\.com/i.test(`${x.type} ${x.url}`) ? 'X' : /telegram|t\.me/i.test(`${x.type} ${x.url}`) ? 'تيليجرام' : /discord/i.test(x.type) ? 'ديسكورد' : 'الموقع');

function launchRow(l) {
  const first = (l.flags || []).find((x) => x.level === 'danger' || x.level === 'warn');
  const p = Number.isFinite(l.progress) ? Math.round(l.progress * 100) : null;
  const mc = l.market?.mcapUsd;
  return html`<li><a class="launch-row" href="#/launch/${l.mint}">
    <span class="lr-score ${l.verdict || 'weak'}" aria-label="التقييم ${l.score ?? 0} من 100">${l.score ?? '—'}</span>
    <span class="lr-main">
      <span class="lr-name"><b>${l.symbol || shortAddr(l.mint)}</b> <small>${l.name}</small></span>
      <span class="lr-sub"><span>${f.ago(l.createdAt)}</span><span>${STAGE_AR[l.stage] || ''}</span>${Number.isFinite(mc) ? html`<span class="num">${f.usd(mc)}</span>` : ''}${l.keyword ? html`<span class="tag">«${l.keyword}»</span>` : ''}${l.trackedDev ? html`<span class="tag">مطوّرك</span>` : ''}${l.smartBuys?.length ? html`<span class="tag">محفظتك</span>` : ''}</span>
      ${first ? html`<span class="lr-flag ${first.level}">${first.text}</span>` : ''}
    </span>
    ${p !== null ? html`<progress class="lr-curve" max="100" value="${p}" aria-label="منحنى الإطلاق ${p}%"></progress>` : ''}
  </a></li>`;
}

function newsRow(n) {
  return html`<li class="news-row">
    <a class="news-main" href="#/launch/${n.mint}">
      <span><b>${n.kind === 'boost' ? 'ترويج مدفوع' : 'بروفايل جديد'}</b> <span class="muted num">${shortAddr(n.mint)}</span> <span class="fine">${f.ago(n.at)}</span></span>
      ${n.description ? html`<span class="news-desc">${n.description}</span>` : ''}
    </a>
    ${n.links.length ? html`<span class="news-links">${n.links.slice(0, 3).map((x) => html`<a href="${x.url}" target="_blank" rel="noopener noreferrer">${linkLabel(x)}</a>`)}</span>` : ''}
  </li>`;
}

const alertRow = (a) => html`<li class="alert-row ${a.level}"><a href="${a.url}">${a.title}</a> <span class="fine">${f.ago(a.at)}</span></li>`;

export function render() {
  const st = radar.status();
  const on = db.settings.radarLive;
  const items = radar.list(filter).slice(0, 60);
  const news = radar.news().slice(0, 12);
  const alerts = radar.alerts().slice(0, 6);
  return html`
    <h1>رادار الإطلاقات</h1>
    <div class="brief-meta">
      <span class="radar-dot ${on ? st.state : 'idle'}" aria-hidden="true"></span>
      <span>${on ? STATE_AR[st.state] || st.state : 'الرادار مطفي'}</span>
      <span><span class="num">${radar.hourCount()}</span> عملة جديدة بآخر ساعة</span>
    </div>
    ${!on ? html`<div class="empty"><p>الرادار مطفي.</p><button class="btn primary" data-act="radar-on">شغّل الرادار</button></div>` : ''}
    <p class="fine">بيشوف كل عملة بتنطلق على pump.fun لحظة إنشائها، بيقرأ روابطها وسوقها وأول بلوكاتها على السلسلة، وبينبهك على الواعدة وعلى قائمتك. البوتات بتشتري بنفس الثانية، وتقريباً 1% بس من الإطلاقات بيوصلوا للتخرج: الرادار بيفلتر الخطر وبيعطيك خطة، مش ضمان ربح.</p>
    <div class="chips" role="group" aria-label="تصفية الإطلاقات">
      ${FILTERS.map(([v, label]) => html`<button class="chip" data-act="radar-filter" data-v="${v}" aria-pressed="${String(filter === v)}">${label} <span class="num">${radar.count(v)}</span></button>`)}
    </div>
    ${items.length ? html`<ul class="launches">${items.map(launchRow)}</ul>` : html`<p class="muted">${EMPTY[filter]}</p>`}
    ${alerts.length ? html`<h2>آخر تنبيهات الرادار</h2><ul class="alert-list">${alerts.map(alertRow)}</ul>` : ''}
    <h2>أخبار المشاريع</h2>
    <p class="fine">مشاريع على سولانا دفعت لتعرض حالها على DexScreener (بروفايل أو ترويج) مع روابط X وتيليجرام: غالباً هي بداية تسويقها. اضغط أي واحد لتفحصه.</p>
    ${news.length ? html`<ul class="news">${news.map(newsRow)}</ul>` : html`<p class="muted">لسا ما وصل شي.</p>`}
    <div class="btn-row"><a class="btn" href="#/radar/setup">قائمتي والتنبيهات</a><button class="btn" data-act="radar-raw">${showRaw ? 'اخفي البث الخام' : 'شو عم يوصل من البث'}</button></div>
    ${showRaw ? html`<pre class="raw" dir="ltr">${radar.raw().slice(0, 6).join('\n\n') || '—'}</pre>` : ''}
    ${disclaimer()}`;
}

export const actions = {
  'radar-filter': (el) => { filter = el.dataset.v; rerender(); },
  'radar-on': () => { setSettings({ radarLive: true }); syncRadar(); rerender(); },
  'radar-raw': () => { showRaw = !showRaw; rerender(); },
};

// --- "قائمتي والتنبيهات" ---------------------------------------------------------

export function renderSetup() {
  const s = db.settings;
  const list = (k) => (s[k] || []).join('\n');
  return html`
    <h1>الرادار: قائمتي والتنبيهات</h1>
    <div class="field check"><label><input type="checkbox" data-change="radar-flag" data-key="radarLive" ${s.radarLive ? 'checked' : ''}> شغّل الرادار وقت التطبيق مفتوح</label></div>
    <div class="field check"><label><input type="checkbox" data-change="radar-flag" data-key="radarAlerts" ${s.radarAlerts ? 'checked' : ''}> نبّهني على الإطلاقات الواعدة وعلى قائمتي</label></div>
    <div class="grid2">
      <div class="field"><label for="r-min">أقل تقييم للتنبيه (من 100)</label><input id="r-min" type="number" inputmode="numeric" min="40" max="95" step="5" value="${s.radarMinScore}" data-change="radar-num" data-key="radarMinScore"></div>
      <div class="field"><label for="r-size">حجم صفقة الإطلاق % من صفقة الميم</label><input id="r-size" type="number" inputmode="numeric" min="10" max="100" step="5" value="${s.launchSizePct}" data-change="radar-num" data-key="launchSizePct"></div>
    </div>
    <div class="field"><label for="r-kw">كلمات بتهمك، وحدة بكل سطر</label>
      <textarea id="r-kw" rows="4" data-change="radar-list" data-key="radarKeywords" placeholder="trump&#10;ai agent">${list('radarKeywords')}</textarea>
      <p class="fine">شفت ترند على X أو خبر؟ اكتب الكلمة هون: أول ما تنطلق عملة باسمها أو بوصفها، أو ينشر مشروع عنها على DexScreener، بيوصلك تنبيه.</p></div>
    <div class="field"><label for="r-dev">مطوّرين بتتابعهم: عنوان محفظة بكل سطر</label>
      <textarea id="r-dev" rows="3" dir="ltr" data-change="radar-list" data-key="trackedDevs">${list('trackedDevs')}</textarea>
      <p class="fine">لحظة ما يطلق واحد منهم عملة جديدة بيوصلك تنبيه، قبل ما تنتشر. بصفحة أي إطلاق في زر «تابع هذا المطوّر».</p></div>
    <div class="field"><label for="r-wal">محافظ ذكية بتتابعها (حتى 10)</label>
      <textarea id="r-wal" rows="3" dir="ltr" data-change="radar-list" data-key="trackedWallets">${list('trackedWallets')}</textarea>
      <p class="fine">كل دقيقة بيشوف شو اشترت. استعملها لتكتشف عملات، مش لتنسخ بعمى: كتير محافظ بتشتري وبتبيع على اللي بينسخوها.</p></div>
    <p class="fine">فحص السلسلة ومتابعة المحافظ بيستعملوا Solana RPC. الروابط العامة مجانية بس بطيئة ومحدودة (بنجرّب Solana وبعدها PublicNode)؛ رابط RPC خاص (مثلاً من Helius) من <a href="#/settings">الإعدادات ← مفاتيح اختيارية</a> أسرع بكثير.</p>
    <div class="btn-row"><a class="btn" href="#/radar">رجوع للرادار</a></div>`;
}

const LIMITS = { radarMinScore: [40, 95], launchSizePct: [10, 100] };

export const setupChanges = {
  'radar-flag': (el) => {
    setSettings({ [el.dataset.key]: el.checked });
    syncRadar();
    radar.refresh();
  },
  'radar-num': (el) => {
    const k = el.dataset.key;
    const v = Number(el.value);
    if (!LIMITS[k] || !Number.isFinite(v)) return;
    const [lo, hi] = LIMITS[k];
    setSettings({ [k]: Math.min(hi, Math.max(lo, Math.round(v))) });
    radar.refresh();
    toast('انحفظ', 'ok');
  },
  'radar-list': (el) => {
    const k = el.dataset.key;
    if (!['radarKeywords', 'trackedDevs', 'trackedWallets'].includes(k)) return;
    let items = el.value.split(/[\n,،]+/).map((x) => x.trim()).filter(Boolean);
    if (k !== 'radarKeywords') {
      const bad = items.filter((x) => !isAddress(x)).length;
      items = items.filter(isAddress);
      if (bad) toast(`تجاهلت ${bad} عنوان مش صالح`, 'warn');
    }
    items = [...new Set(items)].slice(0, k === 'trackedWallets' ? 10 : 50);
    setSettings({ [k]: items });
    radar.refresh();
    toast('انحفظت القائمة', 'ok');
  },
};
