// In-app monitor: while the app is open it checks watched plans, open
// positions and new signals, then alerts with a notification, a sound and a
// vibration. Phones pause web pages in the background; for round-the-clock
// alerts the GitHub monitor (monitor/scan.mjs) sends to Telegram instead.
import { db, save } from './store.js';
import { mids, account } from './data/hyperliquid.js';
import { pairsFor } from './data/solana.js';
import { state, subscribe } from './state.js';
import { toast } from './ui/dom.js';
import * as f from './ui/format.js';
import { strategyById } from './ta/strategies.js';

let timer = null;
let wakeLock = null;
let audio = null;
let running = false;

// Pure decision logic (also used by tests): which events does this price fire?
export function evaluateWatch(w, priceNow, { liqAlertPct = 2 } = {}) {
  const events = [];
  if (!Number.isFinite(priceNow)) return events;
  const dir = w.side === 'short' ? -1 : 1;
  w.fired = w.fired || {};
  const fire = (key, title, body, level) => {
    if (w.fired[key]) return;
    w.fired[key] = Date.now();
    events.push({ key, title, body, level, tag: `${w.id}:${key}`, url: w.kind === 'perp' ? `#/perp/${encodeURIComponent(w.coin)}` : `#/meme/${encodeURIComponent(w.mint)}` });
  };
  // A plan is waiting for its entry, then live, then closed (stop, last target,
  // or the move ran to the first target without ever reaching the entry).
  const targets = w.targets || [];
  if (!w.closed) {
    const reached = w.zone ? priceNow <= w.zone.hi : (priceNow - w.entry) * dir <= 0;
    if (w.entered === undefined) {
      w.entered = reached || (!w.zone && Math.abs(priceNow - w.entry) <= 0.2 * Math.abs(w.entry - w.stop));
    } else if (!w.entered && reached) {
      w.entered = true;
      fire('entry', `${w.label}: وصل السعر للدخول`, `السعر الآن ${f.price(priceNow)}. راجع الخطة قبل التنفيذ.`, 'info');
    }
    if (w.entered) {
      if ((priceNow - w.stop) * dir <= 0) {
        fire('stop', `${w.label}: وصل لوقف الخسارة`, `السعر ${f.price(priceNow)} والوقف ${f.price(w.stop)}. اخرج حسب الخطة.`, 'danger');
        w.closed = true;
      } else {
        targets.forEach((t, k) => {
          if ((priceNow - t) * dir < 0) return;
          fire(`t${k}`, `${w.label}: الهدف ${k + 1} تحقق`, `السعر ${f.price(priceNow)}. ${k === 0 ? 'انقل الوقف لسعر الدخول.' : k === targets.length - 1 ? 'آخر هدف في الخطة.' : 'فكّر بجني جزء من الربح.'}`, 'good');
          if (k === targets.length - 1) w.closed = true;
        });
      }
    } else if (targets.length && (priceNow - targets[0]) * dir >= 0) {
      fire('missed', `${w.label}: فاتت الصفقة`, `وصل السعر للهدف الأول ${f.price(targets[0])} قبل الدخول. لا تلحق السعر.`, 'info');
      w.closed = true;
    }
  }
  if (Number.isFinite(w.liq) && w.liq > 0) {
    const dist = (Math.abs(priceNow - w.liq) / priceNow) * 100;
    if (dist < liqAlertPct) fire('liq', `${w.label}: التصفية قريبة!`, `السعر يبعد ${dist.toFixed(2)}% فقط عن التصفية ${f.price(w.liq)}.`, 'danger');
  }
  w.lastPrice = priceNow;
  w.lastAt = Date.now();
  return events;
}

export function newSignalEvents(results, seen) {
  const events = [];
  for (const r of results || []) {
    const s = r.signal;
    if (!s || s.status !== 'valid' || !r.plan || r.quality === 'weak') continue;
    const key = `${r.coin}|${s.strategy}|${s.time}`;
    if (seen[key]) continue;
    seen[key] = Date.now();
    events.push({
      key, level: 'info', tag: key, url: `#/perp/${encodeURIComponent(r.coin)}`,
      title: `إشارة جديدة: ${r.coin} ${f.SIDE_AR[s.side]}`,
      body: `${strategyById(s.strategy)?.name}، جودة ${f.QUALITY_AR[r.quality]}. الدخول ${f.price(r.plan.entry)} والوقف ${f.price(r.plan.stop)}.`,
    });
  }
  const cutoff = Date.now() - 3 * 86400000;
  for (const [k, t] of Object.entries(seen)) if (t < cutoff) delete seen[k];
  return events;
}

function beep(level) {
  if (!db.settings.sound) return;
  try {
    audio = audio || new (globalThis.AudioContext || globalThis.webkitAudioContext)();
    const o = audio.createOscillator();
    const g = audio.createGain();
    o.frequency.value = level === 'danger' ? 440 : 880;
    g.gain.setValueAtTime(0.0001, audio.currentTime);
    g.gain.exponentialRampToValueAtTime(0.25, audio.currentTime + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + 0.5);
    o.connect(g).connect(audio.destination);
    o.start();
    o.stop(audio.currentTime + 0.55);
  } catch { /* audio not available */ }
}

export function unlockAudio() {
  try {
    audio = audio || new (globalThis.AudioContext || globalThis.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();
  } catch { /* ignore */ }
}

export async function notify(ev) {
  toast(ev.title, ev.level === 'danger' ? 'err' : ev.level === 'good' ? 'ok' : 'info');
  beep(ev.level);
  if (db.settings.vibrate && navigator.vibrate) navigator.vibrate(ev.level === 'danger' ? [300, 120, 300, 120, 300] : [200, 100, 200]);
  if (!db.settings.notify || !('Notification' in globalThis) || Notification.permission !== 'granted') return;
  const opts = { body: ev.body, tag: ev.tag, icon: 'icons/icon-192.png', badge: 'icons/favicon-32.png', data: { url: ev.url }, renotify: true };
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) await reg.showNotification(ev.title, opts);
    else new Notification(ev.title, opts);
  } catch { /* notification blocked */ }
}

export async function checkOnce() {
  if (running) return;
  running = true;
  const events = [];
  try {
    const perpW = db.watch.filter((w) => w.kind === 'perp');
    const memeW = db.watch.filter((w) => w.kind === 'meme');
    let m = null;
    if (perpW.length || db.settings.evmAddress) {
      try { m = await mids(); } catch { m = null; }
    }
    if (m) for (const w of perpW) events.push(...evaluateWatch(w, m[w.coin], db.settings));
    if (memeW.length) {
      try {
        const pairs = await pairsFor(memeW.map((w) => w.mint));
        for (const w of memeW) events.push(...evaluateWatch(w, Number(pairs.get(w.mint)?.priceUsd), db.settings));
      } catch { /* try next round */ }
    }
    if (m && /^0x[0-9a-fA-F]{40}$/.test(db.settings.evmAddress || '')) {
      try {
        const acct = await account(db.settings.evmAddress);
        for (const p of acct.positions) {
          const px = m[p.coin];
          if (!Number.isFinite(px) || !(p.liquidationPx > 0)) continue;
          const pseudo = { id: `pos-${p.coin}-${p.entryPx}`, kind: 'perp', coin: p.coin, side: p.side, label: `مركزك ${p.coin}`, liq: p.liquidationPx, stop: NaN, entry: p.entryPx, fired: (db.posFired ||= {})[`${p.coin}-${p.entryPx}`] ||= {} };
          events.push(...evaluateWatch(pseudo, px, db.settings).filter((e) => e.key === 'liq'));
        }
      } catch { /* try next round */ }
    }
  } finally {
    running = false;
    save();
  }
  for (const ev of events) await notify(ev);
  return events;
}

async function keepAwake(on) {
  try {
    if (on && 'wakeLock' in navigator && document.visibilityState === 'visible') wakeLock = await navigator.wakeLock.request('screen');
    else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch { wakeLock = null; }
}

export function startMonitor() {
  stopMonitor();
  if (!db.settings.monitorOn) return;
  const every = Math.max(1, Number(db.settings.autoRefreshMin) || 5) * 60000;
  timer = setInterval(checkOnce, Math.min(every, 120000));
  checkOnce();
  keepAwake(db.settings.keepAwake);
}

export function stopMonitor() {
  clearInterval(timer);
  timer = null;
  keepAwake(false);
}

globalThis.document?.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && db.settings.monitorOn) {
    keepAwake(db.settings.keepAwake);
    checkOnce();
  }
});

subscribe((patch) => {
  if (!('perps' in patch) || !db.settings.monitorOn || !state.perps) return;
  const evs = newSignalEvents(state.perps.results, db.seenSignals);
  save();
  evs.slice(0, 3).forEach((ev) => notify(ev));
});
