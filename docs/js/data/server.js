// The watcher on Railway: it runs 24/7, so the app asks it for what happened
// while the phone was off (picks, paper trades, learning, world trends). The
// snapshot is read-only and public data only; the last one is kept on the
// phone for the next visit.
import { fetchJSON } from './http.js';
import { db } from '../store.js';
import { set } from '../state.js';

const KEY = 'moner.server';

export const server = { snap: null, at: 0, error: '', busy: false, triedAt: 0 };

try {
  const c = JSON.parse(localStorage.getItem(KEY) || 'null');
  if (c?.snap?.v === 1) Object.assign(server, { snap: c.snap, at: c.at || 0 });
} catch { /* first visit */ }

export function serverUrl() {
  const u = String(db.settings.serverUrl || '').trim().replace(/\/+$/, '');
  return /^https:\/\/[^/\s]+$/.test(u) ? u : '';
}

// The snapshot, at most every `maxAgeMs`; the last good one stays on error. A
// failed read rests a minute unless asked for again (maxAgeMs 0): each read
// redraws the screen, and a redraw must not start the next read.
const REST_MS = 60_000;
export async function loadServer({ maxAgeMs = 30_000 } = {}) {
  const base = serverUrl();
  if (!base) {
    server.error = 'no-url';
    return null;
  }
  const now = Date.now();
  const fresh = server.snap && !server.error && now - server.at < maxAgeMs;
  const resting = server.error && now - server.triedAt < REST_MS;
  if (server.busy || (maxAgeMs > 0 && (fresh || resting))) return server.snap;
  server.busy = true;
  server.triedAt = now;
  set({ serverBusy: true });
  try {
    const snap = await fetchJSON(`${base}/api/v1/snapshot`, { source: 'server', timeoutMs: 12_000, retries: 1 });
    if (snap?.v !== 1) throw new Error('جواب غير متوقع من السيرفر');
    Object.assign(server, { snap, at: Date.now(), error: '' });
    try { localStorage.setItem(KEY, JSON.stringify({ at: server.at, snap })); } catch { /* storage full */ }
  } catch (e) {
    server.error = e.message || 'تعذّر الاتصال';
  } finally {
    server.busy = false;
    set({ serverBusy: false, serverAt: server.at });
  }
  return server.snap;
}

// A new address starts clean: nothing from the old server is shown as the new one's.
export function forgetServer() {
  Object.assign(server, { snap: null, at: 0, error: '' });
  try { localStorage.removeItem(KEY); } catch { /* nothing kept */ }
}

// While a screen that shows the server is open, its snapshot is read every minute.
let timer = null;
export function watchServer(on) {
  if (timer) { clearInterval(timer); timer = null; }
  if (!on) return;
  loadServer();
  timer = setInterval(() => { if (document.visibilityState === 'visible') loadServer(); }, 60_000);
}
