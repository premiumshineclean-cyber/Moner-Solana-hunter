import { html, toast } from '../ui/dom.js';
import * as f from '../ui/format.js';
import { db, setSettings, removeWatch, save } from '../store.js';
import { state } from '../state.js';
import { startMonitor, stopMonitor, checkOnce, notify, unlockAudio } from '../monitor.js';
import { rerender } from '../ui/bus.js';

const toggle = (key, label, hint) => html`
  <label class="switch"><span>${label}${hint ? html`<br><span class="fine">${hint}</span>` : ''}</span>
  <input type="checkbox" data-change="toggle" data-key="${key}" ${db.settings[key] ? 'checked' : ''}></label>`;

function firedText(w) {
  const keys = Object.keys(w.fired || {});
  const stateText = w.closed ? 'انتهت' : w.entered ? 'داخل الصفقة' : w.entered === false ? 'بانتظار الدخول' : 'لم تُفحص بعد';
  if (!keys.length) return stateText;
  const names = { entry: 'وصل للدخول', stop: 'ضرب الوقف', liq: 'اقترب من التصفية', missed: 'فاتت قبل الدخول', t0: 'هدف 1', t1: 'هدف 2', t2: 'هدف 3' };
  return `${stateText}: ${keys.map((k) => names[k] || k).join('، ')}`;
}

export function render() {
  const pos = state.positions?.positions || [];
  const notifState = 'Notification' in globalThis ? Notification.permission : 'unsupported';
  return html`
    <h1>التنبيهات والمراقبة</h1>
    <div class="panel">
      ${toggle('monitorOn', 'المراقبة المباشرة', 'يفحص الخطط المراقبة ومراكزك والإشارات الجديدة والتطبيق مفتوح')}
      ${toggle('notify', 'إشعارات الهاتف', notifState === 'denied' ? 'الإشعارات مرفوضة من إعدادات المتصفح' : notifState === 'unsupported' ? 'هذا المتصفح لا يدعم الإشعارات؛ على آيفون ثبّت التطبيق على الشاشة الرئيسية أولاً' : '')}
      ${toggle('sound', 'صوت التنبيه')}
      ${toggle('vibrate', 'اهتزاز')}
      ${toggle('keepAwake', 'إبقاء الشاشة مضاءة أثناء المراقبة', 'يمنع الهاتف من إيقاف التطبيق، لكنه يستهلك البطارية')}
      <div class="grid2">
        <div class="field"><label for="every">الفحص كل</label>
          <select id="every" data-change="setting" data-key="autoRefreshMin">
            ${[1, 2, 5, 10, 15, 30].map((m) => html`<option value="${m}" ${Number(db.settings.autoRefreshMin) === m ? 'selected' : ''}>${f.duration(m * 60000)}</option>`)}
          </select></div>
        <div class="field"><label for="liqpct">نبّهني إذا التصفية أقرب من %</label>
          <input id="liqpct" type="number" inputmode="decimal" min="0.5" max="20" step="0.5" value="${db.settings.liqAlertPct}" data-change="setting" data-key="liqAlertPct"></div>
      </div>
      <div class="btn-row"><button class="btn" data-act="test-alert">جرّب التنبيه</button><button class="btn" data-act="check-now">افحص الآن</button></div>
    </div>

    <h2>خطط تحت المراقبة</h2>
    ${db.watch.length ? html`<ul class="rows">${db.watch.map((w) => html`
      <li class="row compact">
        <div class="name"><b>${w.label}</b><small>${w.kind === 'perp' ? 'رافعة' : 'ميم'}</small></div>
        <div class="sub">
          <span>الدخول <span class="num">${f.price(w.entry)}</span></span>
          <span>الوقف <span class="num">${f.price(w.stop)}</span></span>
          <span>آخر سعر <span class="num">${f.price(w.lastPrice)}</span></span>
          <span>${firedText(w)}</span>
        </div>
        <div class="end"><button class="btn danger" data-act="unwatch" data-id="${w.id}" aria-label="احذف ${w.label} من المراقبة">احذف</button></div>
      </li>`)}</ul>` : html`<p class="muted">ما في خطط تحت المراقبة. افتح أي صفقة واضغط «راقب الصفقة».</p>`}

    ${pos.length ? html`
      <h2>مراكزك على Phantom Perps</h2>
      <p class="fine">يصلك تنبيه إذا اقترب السعر من سعر التصفية بأقل من ${db.settings.liqAlertPct}%.</p>
      <ul class="rows">${pos.map((p) => html`<li class="row compact"><div class="name"><b>${p.coin}</b><small>${f.SIDE_AR[p.side]}</small></div>
        <div class="sub"><span>الدخول <span class="num">${f.price(p.entryPx)}</span></span><span>التصفية <span class="num">${f.price(p.liquidationPx)}</span></span></div>
        <div class="end"><span class="num ${p.unrealizedPnl >= 0 ? 'long-t' : 'short-t'}">${f.money(p.unrealizedPnl)}</span></div></li>`)}</ul>` : ''}

    <h2>تنبيهات على مدار الساعة</h2>
    <p>الهاتف يوقف صفحات الويب في الخلفية، فالمراقبة هنا تعمل والتطبيق مفتوح. للتنبيهات والهاتف مقفل فعّل «المراقب على GitHub»: يفحص الأسواق كل 15 دقيقة ويرسل لك على تيليجرام.</p>
    <a class="btn" href="#/guide">طريقة التفعيل</a>`;
}

export const changes = {
  toggle: async (el) => {
    const key = el.dataset.key;
    const on = el.checked;
    if (key === 'notify' && on) {
      if (!('Notification' in globalThis)) { el.checked = false; toast('الإشعارات غير مدعومة هنا. على آيفون ثبّت التطبيق على الشاشة الرئيسية.', 'warn'); return; }
      const p = await Notification.requestPermission();
      if (p !== 'granted') { el.checked = false; toast('لم تسمح بالإشعارات', 'warn'); return; }
    }
    if (key === 'sound' && on) unlockAudio();
    setSettings({ [key]: on });
    if (['monitorOn', 'keepAwake', 'notify'].includes(key)) {
      if (db.settings.monitorOn) { unlockAudio(); startMonitor(); } else stopMonitor();
    }
    rerender();
  },
};

export const actions = {
  'test-alert': () => { unlockAudio(); notify({ title: 'تجربة تنبيه من مونر', body: 'هكذا يصلك التنبيه عند الدخول أو الوقف أو الهدف.', level: 'info', tag: 'test', url: '#/alerts' }); },
  'check-now': async () => { const evs = await checkOnce(); if (!evs?.length) toast('فحصت الخطط: لا يوجد جديد', 'ok'); rerender(); },
  unwatch: (el) => { removeWatch(el.dataset.id); save(); rerender(); },
};
