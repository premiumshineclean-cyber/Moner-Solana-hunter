// App shell: hash router, event delegation, status chip, auto refresh,
// service worker and update prompt.
import { setHTML, $, $$, toast } from './ui/dom.js';
import { setRerender, currentHash } from './ui/bus.js';
import * as f from './ui/format.js';
import { state, subscribe, refreshAll, runPerps, runMemes, loadPositions, loadFng } from './state.js';
import { db, setSettings } from './store.js';
import { startMonitor } from './monitor.js';
import * as home from './views/home.js';
import * as hunt from './views/hunt.js';
import * as liveView from './views/live.js';
import * as trends from './views/trends.js';
import * as perps from './views/perps.js';
import * as perp from './views/perp.js';
import * as memes from './views/memes.js';
import * as meme from './views/meme.js';
import * as alerts from './views/alerts.js';
import * as more from './views/more.js';
import * as tools from './views/tools.js';
import * as positions from './views/positions.js';
import * as paper from './views/paper.js';
import * as radarView from './views/radar.js';
import * as launch from './views/launch.js';
import { syncRadar } from './radarRuntime.js';

const view = (render, extra = {}) => ({ render, ...extra });
const ROUTES = [
  { re: /^#?\/?$/, tab: 'home', mod: hunt, name: 'hunt' },
  { re: /^#\/overview$/, tab: 'home', mod: home, name: 'overview' },
  { re: /^#\/live$/, tab: 'more', mod: liveView, name: 'live' },
  { re: /^#\/trends$/, tab: 'trends', mod: trends, name: 'trends' },
  { re: /^#\/perps$/, tab: 'perps', mod: perps, name: 'perps' },
  { re: /^#\/perp\/([^/]+)$/, tab: 'perps', mod: perp, name: 'perp', params: (m) => ({ coin: decodeURIComponent(m[1]) }) },
  { re: /^#\/memes$/, tab: 'memes', mod: memes, name: 'memes' },
  { re: /^#\/meme\/([^/]+)$/, tab: 'memes', mod: meme, name: 'meme', params: (m) => ({ mint: decodeURIComponent(m[1]) }) },
  { re: /^#\/alerts$/, tab: 'more', mod: alerts, name: 'alerts' },
  { re: /^#\/more$/, tab: 'more', mod: view(more.renderMore), name: 'more' },
  { re: /^#\/settings$/, tab: 'more', mod: view(more.renderSettings, { changes: more.changes, actions: more.actions }), name: 'settings' },
  { re: /^#\/sources$/, tab: 'more', mod: view(more.renderSources, { actions: more.actions }), name: 'sources' },
  { re: /^#\/guide$/, tab: 'more', mod: view(more.renderGuide), name: 'guide' },
  { re: /^#\/wallet$/, tab: 'more', mod: view(tools.renderWallet, { actions: tools.actions, changes: tools.changes }), name: 'wallet' },
  { re: /^#\/journal$/, tab: 'more', mod: view(tools.renderJournal, { actions: tools.actions, changes: tools.changes }), name: 'journal' },
  { re: /^#\/positions$/, tab: 'more', mod: positions, name: 'positions' },
  { re: /^#\/paper$/, tab: 'more', mod: paper, name: 'paper' },
  { re: /^#\/radar$/, tab: 'radar', mod: radarView, name: 'radar' },
  { re: /^#\/radar\/setup$/, tab: 'radar', mod: view(radarView.renderSetup, { changes: radarView.setupChanges }), name: 'radar-setup' },
  { re: /^#\/launch\/([^/]+)$/, tab: 'radar', mod: launch, name: 'launch', params: (m) => ({ mint: decodeURIComponent(m[1]) }) },
  { re: /^#\/calc$/, tab: 'more', mod: view(tools.renderCalc, { inputs: tools.inputs, changes: { ...more.changes, ...tools.changes } }), name: 'calc' },
];

const main = document.getElementById('view');
let current = { name: null, hash: null, mod: null };

function match(hash) {
  for (const r of ROUTES) {
    const m = hash.match(r.re);
    if (m) return { ...r, args: r.params ? r.params(m) : {} };
  }
  return { ...ROUTES[0], args: {} };
}

function draw(navigated) {
  const hash = currentHash();
  const r = match(hash);
  if (current.mod?.unmount) current.mod.unmount();
  const y = window.scrollY;
  // A redraw builds the page again: what the user opened on it stays open.
  const opened = navigated ? [] : $$('details[data-k][open]', main).map((d) => d.dataset.k);
  try {
    setHTML(main, r.mod.render(r.args));
  } catch (e) {
    console.error(e);
    setHTML(main, `حدث خطأ في عرض الصفحة: ${e.message}`);
  }
  for (const d of $$('details[data-k]', main)) if (opened.includes(d.dataset.k)) d.open = true;
  current = { name: r.name, hash, mod: r.mod };
  for (const a of $$('.tabbar a')) {
    if (a.dataset.tab === r.tab) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  if (navigated) {
    window.scrollTo(0, 0);
    main.focus({ preventScroll: true });
  } else {
    window.scrollTo(0, y);
  }
  try { r.mod.mount?.(); } catch (e) { console.error(e); }
}

setRerender(() => draw(false));

// Token logos come from other sites; hide one that fails instead of showing a broken icon.
document.addEventListener('error', (e) => {
  if (e.target instanceof HTMLImageElement) e.target.classList.add('img-broken');
}, true);
window.addEventListener('hashchange', () => draw(true));

const globalActions = {
  refresh: () => refreshAll(),
  'scan-perps': () => runPerps(),
  'scan-memes': () => runMemes(),
};

function handler(kind, attr, globals = {}) {
  return (e) => {
    const el = e.target.closest(`[${attr}]`);
    if (!el || !main.contains(el)) return;
    const name = el.getAttribute(attr);
    const fn = current.mod?.[kind]?.[name] || globals[name];
    if (!fn) return;
    if (kind === 'actions' || kind === 'submits') e.preventDefault();
    Promise.resolve(fn(el, e)).catch((err) => toast(err.message || 'حدث خطأ', 'err'));
  };
}
main.addEventListener('click', handler('actions', 'data-act', globalActions));
main.addEventListener('input', handler('inputs', 'data-input'));
main.addEventListener('change', (e) => {
  handler('changes', 'data-change', more.changes)(e);
  const key = e.target?.dataset?.key;
  if (key === 'autoRefreshMin' || key === 'monitorOn') startMonitor();
  if (key === 'evmAddress') loadPositions();
});
main.addEventListener('submit', handler('submits', 'data-submit'));
document.getElementById('refresh-btn').addEventListener('click', () => refreshAll());

// Day or night. A tap that lands on what the phone itself uses goes back to
// following the phone, so the app keeps turning with it at sunset.
// (A cached page from before the button can still load this file: no button then.)
const theme = globalThis.monerTheme;
const themeBtn = document.getElementById('theme-btn');
if (theme && themeBtn) {
  const label = () => themeBtn.setAttribute('aria-label', theme.resolved() === 'light' ? 'شغّل وضع الليل' : 'شغّل وضع النهار');
  themeBtn.addEventListener('click', () => {
    const next = theme.resolved() === 'light' ? 'dark' : 'light';
    const phone = window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    setSettings({ theme: next === phone ? 'auto' : next });
    theme.set(db.settings.theme);
  });
  theme.onChange(() => { label(); draw(false); });
  label();
}

// Status chip in the top bar.
const live = document.getElementById('live');
function updateLive() {
  const busy = state.perpsBusy || state.memesBusy;
  const err = state.perpsError || state.memesError;
  const at = Math.max(state.perps?.at || 0, state.memes?.at || 0);
  live.dataset.state = busy ? 'busy' : err ? 'err' : at ? 'ok' : 'idle';
  live.querySelector('span').textContent = busy ? 'يفحص…' : err ? 'تعذّر الفحص' : at ? f.ago(at) : 'لم يُفحص';
}

// The radar ticks often. Its screens redraw at most every 2 seconds, never under
// the user's typing, and never while a finger is on the screen or the page is
// scrolling: a redraw between touch and release replaces the element under the
// finger and the tap is lost.
let touchedAt = 0;
let radarDrawnAt = 0;
let radarLater = null;
for (const type of ['pointerdown', 'pointerup', 'touchstart', 'touchend', 'scroll']) {
  window.addEventListener(type, () => { touchedAt = Date.now(); }, { capture: true, passive: true });
}
function drawRadar() {
  const now = Date.now();
  const wait = Math.max(touchedAt + 900, radarDrawnAt + 2000) - now;
  if (wait > 0) {
    if (!radarLater) radarLater = setTimeout(() => { radarLater = null; drawRadar(); }, wait);
    return;
  }
  const el = document.activeElement;
  const typing = el && main.contains(el) && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
  if (['radar', 'launch'].includes(current.name) && !typing) {
    radarDrawnAt = now;
    draw(false);
  }
}

subscribe((patch) => {
  const keys = Object.keys(patch);
  if (keys.length === 1 && keys[0] === 'radarAt') {
    drawRadar();
    return;
  }
  // The watcher's snapshot only changes the screens that show it.
  if (keys.every((k) => k === 'serverAt' || k === 'serverBusy')) {
    if (['hunt', 'live', 'trends'].includes(current.name)) draw(false);
    return;
  }
  updateLive();
  if (keys.length === 1 && keys[0] === 'progress') {
    const el = document.getElementById('progress-text');
    if (el && state.progress) el.textContent = state.progress;
    return;
  }
  if (['hunt', 'overview', 'perps', 'memes', 'alerts', 'wallet'].includes(current.name)) draw(false);
});

// Auto refresh while the app is on screen.
function maybeRefresh() {
  if (document.visibilityState !== 'visible') return;
  const every = Math.max(1, Number(db.settings.autoRefreshMin) || 5) * 60000;
  const at = Math.max(state.perps?.at || 0, state.memes?.at || 0, state.lastRefresh || 0);
  if (Date.now() - at >= every && !state.perpsBusy && !state.memesBusy) refreshAll();
}
setInterval(() => { updateLive(); maybeRefresh(); }, 30000);
document.addEventListener('visibilitychange', maybeRefresh);

// Service worker: offline shell, notifications, update prompt.
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').then((reg) => {
    const prompt = (w) => {
      const bar = document.getElementById('update-bar');
      bar.hidden = false;
      bar.querySelector('button').onclick = () => w.postMessage({ type: 'SKIP_WAITING' });
    };
    if (reg.waiting && navigator.serviceWorker.controller) prompt(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) prompt(w); });
    });
  }).catch(() => { /* app still works online */ });
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloading) { reloading = true; location.reload(); } });
  navigator.serviceWorker.addEventListener('message', (e) => {
    if (e.data?.type === 'navigate' && typeof e.data.url === 'string' && e.data.url.startsWith('#/')) location.hash = e.data.url;
  });
}

draw(true);
updateLive();
loadFng();
loadPositions();
startMonitor();
syncRadar();
const cachedAt = Math.max(state.perps?.at || 0, state.memes?.at || 0);
if (cachedAt && Date.now() - cachedAt > 60000) maybeRefresh();
globalThis.__moner = { state, db };
