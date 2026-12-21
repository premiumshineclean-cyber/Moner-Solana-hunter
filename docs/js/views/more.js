import { html, toast } from '../ui/dom.js';
import * as f from '../ui/format.js';
import { db, setSettings, exportData, importData, wipe } from '../store.js';
import { health, clearCache } from '../data/http.js';
import { STRATEGIES } from '../ta/strategies.js';
import { PHANTOM_FEE_PCT } from '../engines/perps.js';
import { rerender } from '../ui/bus.js';
import { forgetServer, loadServer } from '../data/server.js';

export function renderMore() {
  const item = (href, title, sub) => html`<li><a class="row compact" href="${href}"><div class="name"><b>${title}</b></div><div class="sub">${sub}</div><div class="end muted" aria-hidden="true">‹</div></a></li>`;
  return html`
    <h1>المزيد</h1>
    <ul class="rows">
      ${item('#/live', 'السيرفر 24/7', 'الصفقات الوهمية اللي ربحت وخسرت، والتعلّم الذاتي')}
      ${item('#/overview', 'اللوحة الكاملة', 'مراكزك وكل الإشارات والميمز والرادار بصفحة وحدة')}
      ${item('#/alerts', 'التنبيهات', 'الخطط اللي عم تراقبها وتنبيهات الهاتف')}
      ${item('#/positions', 'مراكزي', 'نصيحة لكل مركز مفتوح ونتيجتك الحقيقية من Phantom')}
      ${item('#/paper', 'التداول التجريبي', 'هل الإشارات بتربح فعلاً؟ كل إشارة بتنقاس على السوق الحي')}
      ${item('#/wallet', 'محفظتك', 'رصيد سولانا ومراكز Phantom Perps، قراءة فقط')}
      ${item('#/journal', 'دفتر الصفقات', 'نتيجتك الحقيقية صفقة بصفقة')}
      ${item('#/calc', 'حاسبة الرافعة', 'الحجم والهامش وسعر التصفية')}
      ${item('#/settings', 'الإعدادات', 'المخاطرة، الفلاتر، المفاتيح الاختيارية')}
      ${item('#/sources', 'مصادر البيانات', 'حالة كل مصدر الآن')}
      ${item('#/guide', 'كيف يعمل التطبيق', 'الإشارات، الاختبار، الفحص الأمني، التثبيت، مراقب تيليجرام')}
    </ul>`;
}

const num = (key, label, attrs = {}) => html`<div class="field"><label for="s-${key}">${label}</label><input id="s-${key}" type="number" inputmode="decimal" step="${attrs.step ?? 'any'}" min="${attrs.min ?? 0}" ${attrs.max !== undefined ? html`max="${attrs.max}"` : ''} value="${db.settings[key]}" data-change="setting" data-key="${key}"></div>`;

export function renderSettings() {
  const s = db.settings;
  return html`
    <h1>الإعدادات</h1>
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

const SOURCES = [
  ['hyperliquid', 'Hyperliquid', 'أسعار وشموع وأسواق Phantom Perps ومراكزك. أساسي.'],
  ['dexscreener', 'DexScreener', 'اكتشاف عملات الميم وأزواج التداول. أساسي.'],
  ['rugcheck', 'RugCheck', 'تقرير أمان العملة. أساسي للفحص.'],
  ['geckoterminal', 'GeckoTerminal', 'العملات الرائجة وشموع الميم. محدود الطلبات.'],
  ['jupiter', 'Jupiter', 'جودة التداول وعدد الحاملين. اختياري.'],
  ['trench', 'trench.bot', 'المحافظ المجمّعة وتاريخ المطوّر. اختياري وغير رسمي.'],
  ['alternative.me', 'مؤشر الخوف والطمع', 'مزاج السوق العام. اختياري.'],
  ['coingecko', 'CoinGecko', 'قيمة سوق الكريبتو كله وحصة البيتكوين. اختياري.'],
  ['solana-rpc', 'Solana RPC', 'رصيد محفظتك وفحص السلسلة للإطلاقات (Solana العام ثم PublicNode، أو رابطك).'],
];

export function renderSources() {
  return html`
    <h1>مصادر البيانات</h1>
    <p class="fine">كل المصادر عامة وللقراءة فقط. إذا تعطل مصدر اختياري يكمل التطبيق بدونه ويوضح ما نقص.</p>
    <div class="tbl-wrap"><table class="tbl">
      <thead><tr><th>المصدر</th><th>الحالة</th><th>آخر نجاح</th><th>آخر خطأ</th></tr></thead>
      <tbody>${SOURCES.map(([key, name, about]) => {
        const h = health[key];
        const st = !h ? 'لم يُستخدم بعد' : h.lastErrorAt && (!h.lastOk || h.lastErrorAt > h.lastOk) ? 'متعطل' : 'يعمل';
        return html`<tr><td><b>${name}</b><br><span class="fine">${about}</span></td><td class="${st === 'يعمل' ? 'long-t' : st === 'متعطل' ? 'short-t' : 'muted'}">${st}</td>
          <td>${h?.lastOk ? f.ago(h.lastOk) : '—'}${h?.latencyMs ? html`<br><span class="fine num">${h.latencyMs}ms</span>` : ''}</td><td>${h?.lastError ? html`${h.lastError}<br><span class="fine">${f.ago(h.lastErrorAt)}</span>` : '—'}</td></tr>`;
      })}</tbody>
    </table></div>
    <div class="btn-row"><button class="btn" data-act="clear-cache">امسح الذاكرة المؤقتة</button></div>`;
}

export function renderGuide() {
  return html`
    <h1>كيف يعمل التطبيق</h1>
    <h2>صفقات الرافعة</h2>
    <p>يجلب أسواق Phantom Perps من Hyperliquid (نفس الأسعار والرافعة القصوى)، ويحلل أكثر الأسواق تداولاً مع BTC وETH وSOL دائماً. لكل سوق يختبر أربع استراتيجيات على تاريخه هو، ولا يعرض إشارة إلا من استراتيجية كانت رابحة على نفس السوق بعد الرسوم.</p>
    <ul class="reasons">${STRATEGIES.map((s) => html`<li><b>${s.name}:</b> ${s.about}</li>`)}</ul>
    <p>كل إشارة فيها الدخول والوقف وثلاثة أهداف (1R و2R و3R)، وأعلى رافعة تبقي التصفية أبعد من الوقف بمرة ونصف، وحجم الصفقة بحيث تخسر النسبة التي حددتها فقط إذا ضرب الوقف.</p>
    <h3>قراءة الاختبار التاريخي</h3>
    <p>R هي مقدار المخاطرة. +0.3R تعني أن الصفقة الواحدة ربحت في المتوسط 30% مما خاطرت به بعد الرسوم. «قوي» يحتاج 12 صفقة على الأقل ومتوسطاً فوق 0.15R وعامل ربح فوق 1.3 وأداءً موجباً في آخر 30% من الفترة. النتائج التاريخية لا تضمن المستقبل.</p>
    <h3>الرسوم والرافعة</h3>
    <p>Phantom يأخذ 0.05% فوق رسوم Hyperliquid (0.045%)، أي ${PHANTOM_FEE_PCT}% عند الدخول ومثلها عند الخروج من قيمة المركز. على 40× هذا يساوي تقريباً 7.6% من الهامش في كل صفقة كاملة. بيتكوين على 40× تُصفّى بحركة 1.27% تقريباً عكسك.</p>

    <h2>عملات الميم</h2>
    <p>يكتشف العملات من DexScreener وGeckoTerminal، يرتبها بالزخم (عدد الصفقات، نسبة المشترين، الحجم، السيولة، العمر)، ثم يفحص الأفضل بقواعد ملفك meme-coin-hunter حرفياً. ما لا تعطيه المصادر المجانية بثقة (المحافظ المجمّعة، القنّاصون، تاريخ المطوّر، الاستنساخ) يبقى «مجهولاً» وتكمله أنت من Bubblemaps أو GMGN.</p>
    <p>خطة الدخول: لا تشترِ الشمعة الخضراء، ادخل عند تصحيح 0.5-0.618 من آخر موجة مع عودة الحجم، وقف بين 15% و30%، اسحب رأس مالك عند 2x، وبيع الباقي على درجات. اخرج كلياً إذا باع المطوّر.</p>

    <h2>تثبيت التطبيق على الهاتف</h2>
    <p>آيفون: افتح الرابط في Safari ← زر المشاركة ← «إضافة إلى الشاشة الرئيسية». أندرويد: افتح في Chrome ← القائمة ← «تثبيت التطبيق». بعد التثبيت يفتح بملء الشاشة ويعمل بدون إنترنت على آخر بيانات محفوظة.</p>

    <h2 id="monitor">مراقب على مدار الساعة (تيليجرام)</h2>
    <p>في مستودعك على GitHub ملف monitor.yml يفحص الأسواق كل 15 دقيقة ويرسل الإشارات الجديدة على تيليجرام. هو معطل حتى تفعّله أنت:</p>
    <ul class="reasons">
      <li>أنشئ بوت تيليجرام عبر @BotFather وخذ التوكن، وأرسل له أي رسالة.</li>
      <li>في GitHub: Settings ← Secrets and variables ← Actions ← أضف السر TELEGRAM_BOT_TOKEN.</li>
      <li>في نفس الصفحة، تبويب Variables، أضف المتغير MONITOR_ENABLED بقيمة true.</li>
      <li>من تبويب Actions شغّل «Market monitor» يدوياً مرة للتجربة.</li>
    </ul>
    <p class="fine">GitHub يوقف الجدولة بعد 60 يوماً بدون نشاط في المستودع؛ شغّله يدوياً مرة لإعادة تفعيلها.</p>

    <h2>الخصوصية والأمان</h2>
    <p>لا حسابات ولا خوادم. كل شيء محفوظ على هاتفك. التطبيق لا يطلب توقيعاً ولا مفتاحاً خاصاً ولا ينفّذ أي صفقة؛ أنت تنفّذ بنفسك في Phantom.</p>
    <p class="fine">هذه أداة تحليل تعليمية وليست نصيحة مالية. أغلب عملات الميم تنتهي إلى الصفر، والرافعة قد تصفّي الحساب بسرعة.</p>`;
}

export const changes = {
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
    try { importData(await file.text()); toast('استُوردت البيانات', 'ok'); rerender(); } catch (e) { toast(e.message || 'ملف غير صالح', 'err'); }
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
    toast('مُسحت البيانات', 'ok');
    rerender();
  },
  'clear-cache': () => { clearCache(); toast('مُسحت الذاكرة المؤقتة', 'ok'); },
};
