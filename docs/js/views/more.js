import { html, toast } from '../ui/dom.js';
import * as f from '../ui/format.js';
import { db, setSettings, exportData, importData, wipe } from '../store.js';
import { health, clearCache } from '../data/http.js';
import { STRATEGIES } from '../ta/strategies.js';
import { PHANTOM_FEE_PCT } from '../engines/perps.js';
import { rerender } from '../ui/bus.js';
import { forgetServer, loadServer, server } from '../data/server.js';
import { SOURCES, sourceReport } from '../engines/quality.js';
import { MEME_FACTORS, SCORE_BASE, ENTER_MIN } from '../engines/score.js';
import { botSteps } from '../ui/parts.js';

export function renderMore() {
  const item = (href, title, sub) => html`<li><a class="row compact" href="${href}"><div class="name"><b>${title}</b></div><div class="sub">${sub}</div><div class="end muted" aria-hidden="true">‹</div></a></li>`;
  return html`
    <h1>المزيد</h1>
    <ul class="rows">
      ${item('#/live', 'السيرفر 24/7', 'بوت تيليجرام، هل الدرجة صادقة، الصفقات الوهمية، والتعلّم')}
      ${item('#/overview', 'اللوحة الكاملة', 'مراكزك وكل الإشارات والميمز والرادار بصفحة وحدة')}
      ${item('#/alerts', 'التنبيهات', 'الخطط اللي عم تراقبها وتنبيهات الهاتف')}
      ${item('#/positions', 'مراكزي', 'نصيحة لكل مركز مفتوح ونتيجتك الحقيقية من Phantom')}
      ${item('#/paper', 'التداول التجريبي', 'هل الإشارات بتربح فعلاً؟ كل إشارة بتنقاس على السوق الحي')}
      ${item('#/wallet', 'محفظتك', 'رصيد سولانا ومراكز Phantom Perps، قراءة فقط')}
      ${item('#/journal', 'دفتر الصفقات', 'نتيجتك الحقيقية صفقة بصفقة')}
      ${item('#/calc', 'حاسبة الرافعة', 'الحجم والهامش وسعر التصفية')}
      ${item('#/settings', 'الإعدادات', 'المخاطرة، الليل والنهار، الفلاتر، المفاتيح الاختيارية')}
      ${item('#/sources', 'مصادر البيانات', 'مين شغّال هلق، ووزن كل مصدر بالتقييم')}
      ${item('#/guide', 'كيف يعمل التطبيق', 'كيف منحسب الدرجة، الرافعة، الإشارات المبكرة، البوت، التثبيت')}
    </ul>`;
}

const num = (key, label, attrs = {}) => html`<div class="field"><label for="s-${key}">${label}</label><input id="s-${key}" type="number" inputmode="decimal" step="${attrs.step ?? 'any'}" min="${attrs.min ?? 0}" ${attrs.max !== undefined ? html`max="${attrs.max}"` : ''} value="${db.settings[key]}" data-change="setting" data-key="${key}"></div>`;

export function renderSettings() {
  const s = db.settings;
  return html`
    <h1>الإعدادات</h1>
    <h2>الشكل</h2>
    <div class="field"><label for="s-theme">الليل والنهار</label>
      <select id="s-theme" data-change="theme">
        ${[['auto', 'متل الهاتف (تلقائي)'], ['light', 'نهاري دايماً'], ['dark', 'ليلي دايماً']].map(([v, l]) => html`<option value="${v}" ${s.theme === v ? 'selected' : ''}>${l}</option>`)}
      </select></div>

    <h2>المخاطرة</h2>
    <div class="grid2">
      ${num('accountUsd', 'رصيد الحساب $', { min: 1 })}
      ${num('riskPct', 'المخاطرة لكل صفقة رافعة %', { min: 0.1, max: 10, step: 0.1 })}
      ${num('levCap', 'أقصى رافعة تقبلها', { min: 1, max: 50, step: 1 })}
      ${num('memeAllocPct', 'ميزانية الميم % من المحفظة', { min: 1, max: 50, step: 1 })}
      ${num('memePerTradePct', 'صفقة الميم % من ميزانيتها', { min: 1, max: 100, step: 1 })}
      ${num('dailyLossPct', 'حد الخسارة اليومي % من الحساب', { min: 0, max: 20, step: 0.5 })}
      ${num('maxOpenRiskPct', 'أقصى مخاطرة مفتوحة معاً % من الحساب', { min: 0.5, max: 20, step: 0.5 })}
    </div>
    <p class="fine">حد الخسارة اليومي يقرأ خسارتك المحققة من سجل Hyperliquid، ولما توصله بصفحة «مراكزي» بيقلك توقف لليوم. 0 بيطفيه.</p>
    <p class="fine">قاعدة صناع المحتوى: الميم 10-20% من المحفظة كحد أقصى، ومال تقدر تخسره كله.</p>

    <h2>الرافعة</h2>
    <div class="grid2">
      <div class="field"><label for="s-tf">فريم التحليل</label>
        <select id="s-tf" data-change="setting" data-key="perpTf">
          ${[['15m', '15 دقيقة'], ['1h', 'ساعة (موصى به)'], ['4h', '4 ساعات']].map(([v, l]) => html`<option value="${v}" ${s.perpTf === v ? 'selected' : ''}>${l}</option>`)}
        </select></div>
      ${num('perpTop', 'عدد الأسواق المفحوصة', { min: 3, max: 40, step: 1 })}
    </div>
    <p class="fine">على فريم 15 دقيقة يكون الوقف قريباً فتأكل رسوم Phantom (${(PHANTOM_FEE_PCT * 2).toFixed(2)}% ذهاباً وإياباً) جزءاً كبيراً من الربح؛ فريم الساعة أنسب غالباً.</p>

    <h2>فلاتر الميم</h2>
    <div class="grid2">
      ${num('minLiquidity', 'أقل سيولة $')}
      ${num('minMcap', 'أقل قيمة سوقية $')}
      ${num('maxMcap', 'أعلى قيمة سوقية $')}
      ${num('minVolH1', 'أقل حجم بالساعة $')}
      ${num('minAgeMin', 'أقل عمر بالدقائق')}
      ${num('maxAgeDays', 'أكبر عمر بالأيام')}
      ${num('screenTop', 'عدد العملات للفحص الأمني', { min: 3, max: 25, step: 1 })}
    </div>
    <label class="switch"><span>استخدم trench.bot لنسبة المحافظ المجمّعة<br><span class="fine">مصدر مجاني غير رسمي؛ إذا تعطل يبقى الحقل للإدخال اليدوي</span></span><input type="checkbox" data-change="toggle-setting" data-key="useTrench" ${s.useTrench ? 'checked' : ''}></label>

    <h2>السيرفر 24/7</h2>
    <div class="field"><label for="s-server">عنوان السيرفر</label><input id="s-server" class="ltr" type="url" autocomplete="off" value="${s.serverUrl}" placeholder="https://…" data-change="setting-text" data-key="serverUrl"><span class="hint">السيرفر على Railway بيصطاد وبيتعلّم وأنت نايم. التطبيق بيقرأ منه الترتيب والصفقات الوهمية والترندات بس، وما بيبعتله شي.</span></div>

    <h2>مفاتيح اختيارية</h2>
    <p class="fine">التطبيق يعمل بدونها. تُحفظ على هذا الهاتف فقط ولا تُرسل إلا للخدمة نفسها.</p>
    <div class="field"><label for="s-jup">مفتاح Jupiter API</label><input id="s-jup" class="ltr" type="password" autocomplete="off" value="${s.jupiterKey}" data-change="setting-text" data-key="jupiterKey"></div>
    <div class="field"><label for="s-rpc">رابط Solana RPC خاص</label><input id="s-rpc" class="ltr" type="url" autocomplete="off" value="${s.rpcUrl}" placeholder="https://…" data-change="setting-text" data-key="rpcUrl"><span class="hint">اختياري. بدونه بنجرّب رابط Solana العام وبعده PublicNode المجاني. رابط خاص (مثل Helius) أسرع وأثبت.</span></div>

    <h2>بياناتك</h2>
    <div class="btn-row">
      <button class="btn" data-act="export">صدّر نسخة احتياطية</button>
      <label class="btn">استورد نسخة<input type="file" accept="application/json" data-change="import" class="sr-only"></label>
      <button class="btn danger" data-act="wipe">امسح كل البيانات</button>
    </div>`;
}

// --- sources -----------------------------------------------------------------------------

const ABOUT = {
  hyperliquid: 'أسعار وشموع وأسواق Phantom Perps ومراكزك. أساسي.',
  dexscreener: 'اكتشاف عملات الميم وأزواج التداول. أساسي.',
  rugcheck: 'تقرير أمان العملة. أساسي للفحص.',
  chain: 'السكّ والتجميد وأكبر المحافظ وفحص الإطلاقات، ورصيد محفظتك (رابط سولانا العام، بعده PublicNode، أو رابطك).',
  geckoterminal: 'عدد المشترين المختلفين وشموع الميم والرائج. محدود الطلبات.',
  jupiter: 'جودة التداول وعدد الحاملين. اختياري.',
  trench: 'المحافظ المجمّعة وتاريخ المطوّر. اختياري وغير رسمي.',
  fng: 'مزاج السوق العام. اختياري.',
  coingecko: 'قيمة سوق الكريبتو كله وحصة البيتكوين. اختياري.',
};
const STATE = { ok: ['ok', 'شغّال'], shaky: ['warn', 'متقطّع'], down: ['bad', 'واقف'], idle: ['off', 'لسا ما انطلب'] };
const ORDER = { down: 0, shaky: 1, ok: 2, idle: 3 };
const badge = (state) => { const [cls, ar] = Object.hasOwn(STATE, state) ? STATE[state] : STATE.idle; return html`<span class="dot-ok ${cls}" aria-hidden="true"></span>${ar}`; };

export function renderSources() {
  const mine = sourceReport(health);
  const theirs = Array.isArray(server.snap?.quality) ? server.snap.quality : [];
  const list = [...mine].sort((a, b) => ORDER[a.state] - ORDER[b.state]);
  const bad = mine.filter((x) => x.state === 'down' || x.state === 'shaky').length;
  return html`
    <h1>مصادر البيانات</h1>
    <p class="brief small">${bad ? html`<strong>${bad === 1 ? 'في مصدر واحد مش مستقر هلق.' : bad === 2 ? 'في مصدرين مش مستقرين هلق.' : `في ${bad} مصادر مش مستقرة هلق.`}</strong> التقييم بيعتمد عليها أقل، والثقة بتنزل.` : mine.every((x) => x.state === 'idle') ? 'لسا ما طلبنا بيانات بهالزيارة. اكبس اصطاد وارجع.' : html`<strong>كل المصادر اللي طلبناها عم ترد.</strong>`}</p>
    <ul class="src-list">${list.map((x) => {
      const h = health[SOURCES[x.id].health];
      const other = theirs.find((q) => q.id === x.id);
      const weight = Math.round(x.trust * x.reliability * 100);
      return html`<li>
        <div class="sl-top"><b>${x.ar}</b><span class="sl-state">${badge(x.state)}</span></div>
        <p class="fine">${ABOUT[x.id] || ''}</p>
        <div class="sl-weight"><span>وزنه بالتقييم</span><span class="bar" aria-hidden="true"><i style="inline-size:${weight}%"></i></span><b class="num">${weight}%</b></div>
        <p class="sl-facts">${x.state === 'idle' ? '' : html`<span>${x.lastOk ? `آخر رد ${f.ago(x.lastOk)}` : 'ما رد ولا مرة'}</span>${h?.latencyMs ? html`<span><span class="num">${h.latencyMs}ms</span></span>` : ''}<span>نجح <span class="num">${x.ok}</span> من <span class="num">${x.ok + x.fail}</span></span>`}${other ? html`<span>على السيرفر: ${badge(other.state)}</span>` : ''}</p>
        ${x.error ? html`<p class="sl-err">آخر خطأ ${f.ago(h?.lastErrorAt)}: <span class="num">${x.error}</span></p>` : ''}
      </li>`;
    })}</ul>
    <p class="fine">كل المصادر عامة وللقراءة فقط. الوزن بيبلّش من قرب المصدر من الحقيقة (السلسلة والمنصة أعلى من المواقع اللي بتنقل عنها)، وبينزل مع كل طلب بيفشل. إذا وقف مصدر اختياري بيكمّل التطبيق بدونه وبيقلك شو نقص.</p>
    <div class="btn-row"><button class="btn" data-act="clear-cache">امسح الذاكرة المؤقتة</button></div>`;
}

// --- the guide ---------------------------------------------------------------------------------

const signed = (x) => (x > 0 ? `+${x}` : x < 0 ? `−${Math.abs(x)}` : '0');

export function renderGuide() {
  return html`
    <h1>كيف يعمل التطبيق</h1>
    <p class="brief small">اكبس <strong>اصطاد</strong> وشوف الدرجة والتوصية والمستويات. القرار والتنفيذ إلك، من محفظتك.</p>

    <h2>الدرجة من 100</h2>
    <p>كل صفقة، رافعة أو ميم أو إطلاق، بتاخد درجة وحدة بنفس الطريقة على الهاتف والسيرفر والبوت. من <b class="num">${ENTER_MIN}</b> وطالع «مناسبة للدخول». تحتها «غير مناسبة حالياً» مع شو بيغيّرها. وإذا فيها خطر حقيقي بتطلع «عالية المخاطر» مهما كانت ميزاتها.</p>
    <p>الميم بتبلّش من <b class="num">${SCORE_BASE}</b>، وكل عامل بيزيد أو بينقّص ضمن حدّه:</p>
    <div class="tbl-wrap"><table class="tbl">
      <thead><tr><th scope="col">العامل</th><th scope="col">أقصى خصم</th><th scope="col">أقصى زيادة</th></tr></thead>
      <tbody>${Object.values(MEME_FACTORS).map((x) => html`<tr><th scope="row">${x.ar}</th><td class="num ${x.min < 0 ? 'short-t' : 'muted'}">${signed(x.min)}</td><td class="num long-t">${signed(x.max)}</td></tr>`)}</tbody>
    </table></div>
    <p class="fine">وفي سقوف ما بتعوّضها أي ميزة، متل صلاحية سكّ مفتوحة، مطوّر باع، فحص ناقص، أو سعر قديم: الدرجة بتوقف عند السقف وبينكتب السبب.</p>
    <h3>الثقة بالبيانات</h3>
    <p>كل رقم معه مصدره ووقته. السلسلة والمنصة نفسها وزنها كامل، والمواقع اللي بتنقل عنها أقل. القديم بيفقد قيمته، والناقص بينحسب ناقص مش سليم، وإذا مصدرين اختلفوا مناخد الأسوأ. ولما الثقة بتضعف، الدرجة إلها سقف.</p>
    <h3>قابلية الانفجار</h3>
    <p>رقم لحاله: قديش ممكن تتحرك بقوة إذا مشيت. عالية ما بتعني أأمن، وما بترفع الدرجة.</p>

    <h2>صفقات الرافعة</h2>
    <p>التطبيق بيجيب أسواق Phantom Perps من Hyperliquid (نفس الأسعار ونفس أقصى رافعة)، وبيحلّل الأكثر تداولاً مع BTC وETH وSOL دايماً. على كل سوق بيجرّب ${STRATEGIES.length === 4 ? 'أربع' : STRATEGIES.length} استراتيجيات على تاريخه هو، وما بيعرض إشارة إلا من استراتيجية ربحت على نفس السوق بعد الرسوم.</p>
    <ul class="reasons">${STRATEGIES.map((s) => html`<li><b>${s.name}:</b> ${s.about}</li>`)}</ul>
    <p>كل إشارة فيها الدخول والوقف وتلات أهداف (1R و2R و3R)، وأعلى رافعة بتخلّي التصفية أبعد من الوقف بمرة ونص، وحجم بيخسّرك النسبة اللي حددتها بس إذا ضرب الوقف.</p>
    <h3>قراءة الاختبار التاريخي</h3>
    <p>R هي قديش خاطرت. +0.3R يعني الصفقة ربحت وسطياً 30% من اللي خاطرت فيه بعد الرسوم. «قوي» بدها 12 صفقة ع الأقل، ومتوسط فوق 0.15R، وعامل ربح فوق 1.3، ونتيجة موجبة بآخر 30% من الفترة. النتائج التاريخية ما بتضمن المستقبل.</p>
    <h3>الرسوم والرافعة</h3>
    <p>Phantom بياخد 0.05% فوق رسوم Hyperliquid (0.045%)، يعني ${PHANTOM_FEE_PCT}% عند الدخول ومتلها عند الخروج من قيمة المركز. على 40× هاد تقريباً 7.6% من الهامش بكل صفقة كاملة. وبيتكوين على 40× بيتصفّى بحركة 1.27% تقريباً عكسك.</p>

    <h2>عملات الميم</h2>
    <p>بيكتشف العملات من DexScreener وGeckoTerminal، بيرتّبها بالزخم (عدد الصفقات، نسبة المشترين، الحجم، السيولة، العمر)، وبيفحص الأفضل بقواعد ملفك meme-coin-hunter حرفياً. اللي ما بتعطيه المصادر المجانية بثقة بيضل «مش معروف»، وبتكمّله أنت من Bubblemaps أو GMGN.</p>
    <p>خطة الدخول: لا تشتري الشمعة الخضراء. ادخل عند تصحيح 0.5–0.618 من آخر موجة مع رجعة الحجم، والوقف بين 15% و30%، واسحب رأس مالك عند 2x، وبيع الباقي على درجات. اطلع كلياً إذا باع المطوّر.</p>

    <h2>الإشارات المبكرة</h2>
    <p>السيرفر بيقرأ ترند جوجل والأخبار وريديت وبلوسكاي وماستودون وويكيبيديا كل 10 دقايق، وبيدوّر على موضوع طلع فوق مستواه المعتاد بأكتر من مكان. لكل موضوع تلات أجوبة: ساخن؟ إطلاق قريب؟ وقديش واثقين؟ الرياضة والمال والطقس والأخبار المأساوية بتنشال من القائمة.</p>
    <p>كل توقع بينفحص بعد يوم مقابل الإطلاقات الحقيقية على pump.fun، والنسبة اللي بتشوفها بتتصلّح من النتائج.</p>

    <h2>التعلّم من النتائج</h2>
    <p>كل عملة بيحكم عليها السيرفر بتنتابع 24 ساعة: سعرها بعد ساعة و4 ساعات ويوم، وأعلى وأدنى نقطة وصلتها. من هالسجل منعرف إذا الدرجة صادقة، ومنعدّل أوزان العوامل بخطوات صغيرة، وكل تعديل بينفحص على آخر النتائج اللي ما شافها وبيرجع لورا إذا ضرّ. النتيجة كلها بصفحة <a href="#/live">السيرفر 24/7</a>.</p>

    <h2 id="monitor">بوت تيليجرام</h2>
    <p>البوت بيشتغل على السيرفر: بيبعتلك أول ما تطلع فرصة، وبيجاوبك على أوامر متل <span class="num">/top</span> و<span class="num">/early</span>، وبيفحص أي عملة بتبعتله عنوانها. حالته بصفحة <a href="#/live">السيرفر 24/7</a>.</p>
    ${botSteps()}
    <h3>بدون سيرفر</h3>
    <p>إذا بدك التنبيهات بس بلا سيرفر، بمستودعك على GitHub ملف monitor.yml بيفحص الأسواق كل 15 دقيقة. هو مطفي لحد ما تشغّله، ولا تشغّله مع السيرفر بنفس البوت.</p>
    <ul class="reasons">
      <li>على <bdi>GitHub</bdi>: <bdi>Settings</bdi> ← <bdi>Secrets and variables</bdi> ← <bdi>Actions</bdi>، وضيف السر <bdi>TELEGRAM_BOT_TOKEN</bdi>.</li>
      <li>بنفس الصفحة، تبويب <bdi>Variables</bdi>، ضيف المتغيّر <bdi>MONITOR_ENABLED</bdi> بقيمة <bdi>true</bdi>.</li>
      <li>من تبويب Actions شغّل «Market monitor» بإيدك مرة للتجربة.</li>
    </ul>
    <p class="fine">GitHub بيوقّف الجدولة بعد 60 يوم بلا نشاط بالمستودع؛ شغّله بإيدك مرة لترجع.</p>

    <h2>تثبيت التطبيق على الهاتف</h2>
    <p>آيفون: افتح الرابط بـ Safari ← زر المشاركة ← «إضافة إلى الشاشة الرئيسية». أندرويد: افتحه بـ Chrome ← القائمة ← «تثبيت التطبيق». بعدها بيفتح بملء الشاشة، وبيشتغل بلا إنترنت على آخر بيانات محفوظة.</p>

    <h2>الخصوصية والأمان</h2>
    <p>بلا حساب ولا تسجيل. إعداداتك ودفترك وعناوين محافظك محفوظين على هاتفك بس، والتطبيق ما بيبعت منهم شي للسيرفر. لا التطبيق ولا السيرفر ولا البوت بيطلبوا توقيع أو مفتاح خاص، وما بينفّذوا ولا صفقة: أنت بتنفّذ بإيدك على Phantom.</p>
    <p class="fine">هاي أداة تحليل تعليمية وليست نصيحة مالية. أغلب عملات الميم بتوصل للصفر، والرافعة ممكن تصفّي الحساب بسرعة.</p>`;
}

// The look on screen follows what is stored, whoever changed it.
const applyTheme = () => globalThis.monerTheme?.set(db.settings.theme);

export const changes = {
  theme: (el) => { setSettings({ theme: el.value }); applyTheme(); toast('حُفظ', 'ok'); },
  setting: (el) => {
    const key = el.dataset.key;
    const isNum = el.type === 'number' || /^\d+(\.\d+)?$/.test(el.value);
    const val = isNum ? Number(el.value) : el.value;
    if (isNum && !Number.isFinite(val)) { toast('قيمة غير صالحة', 'warn'); return; }
    setSettings({ [key]: val });
    toast('حُفظ', 'ok');
  },
  'setting-text': (el) => {
    const key = el.dataset.key;
    const val = el.value.trim();
    if (key === 'rpcUrl' && val && !/^https:\/\//.test(val)) { toast('الرابط يجب أن يبدأ بـ https://', 'warn'); return; }
    if (key === 'serverUrl' && val && !/^https:\/\/[^/\s]+\/?$/.test(val)) { toast('اكتب عنوان السيرفر بس، مثل https://اسم.up.railway.app', 'warn'); return; }
    setSettings({ [key]: val });
    toast('حُفظ على هذا الهاتف', 'ok');
    if (key === 'serverUrl') { forgetServer(); loadServer({ maxAgeMs: 0 }); }
  },
  'toggle-setting': (el) => { setSettings({ [el.dataset.key]: el.checked }); },
  import: async (el) => {
    const file = el.files?.[0];
    if (!file) return;
    try { importData(await file.text()); applyTheme(); toast('استُوردت البيانات', 'ok'); rerender(); } catch (e) { toast(e.message || 'ملف غير صالح', 'err'); }
  },
};

export const actions = {
  export: () => {
    const blob = new Blob([exportData()], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `moner-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  },
  wipe: () => {
    if (!confirm('مسح كل الإعدادات والدفتر والمراقبة من هذا الهاتف؟')) return;
    wipe();
    localStorage.removeItem('moner:cache:v1');
    applyTheme();
    toast('مُسحت البيانات', 'ok');
    rerender();
  },
  'clear-cache': () => { clearCache(); toast('مُسحت الذاكرة المؤقتة', 'ok'); },
};
