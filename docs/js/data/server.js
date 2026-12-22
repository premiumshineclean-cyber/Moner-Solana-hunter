// The watcher on Railway: it runs 24/7, so the app asks it for what happened
// while the phone was off (picks, paper trades, learning, world trends). The
// snapshot is read-only and public data only; the last one is kept on the
// phone for the next visit.
import { fetchJSON } from './http.js';
import { isMint } from './solana.js';
import { db } from '../store.js';
import { set } from '../state.js';
import { REGIME_AR, regimeLevel } from '../engines/regime.js';
import { TREND, SRC_AR } from '../engines/narratives.js';
import { WEIGHT_MIN, WEIGHT_MAX } from '../engines/score.js';
import { oddsOf } from '../engines/outcomes.js';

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

// --- what the phone's own scoring takes from the server --------------------------

const MIN = 60_000;
const HOUR = 60 * MIN;
// How old each reading may be: the market turns within the hour, a story within
// hours, and weights moved by weeks of results stand longer.
const SHARE_MS = { market: 45 * MIN, hot: 2 * HOUR, weights: 72 * HOUR };
const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const text = (x, max) => (typeof x === 'string' ? x.slice(0, max) : '');

// The market around the trades, the world's hot words, the weights its results
// moved, the first blocks it read and what each score did, so that a coin gets
// the same score on the phone and on the server. The snapshot comes from
// outside the app: only well-formed readings young enough to use get through,
// and whatever is missing is null, never a guess.
export function serverContext(snap = server.snap, now = Date.now()) {
  const young = (at, max) => fin(at) && at <= now + 5 * MIN && now - at <= max;
  const m = snap?.market;
  const score = fin(m?.score) ? Math.max(-100, Math.min(100, Math.round(m.score))) : null;
  const regime = score !== null && young(m.at, SHARE_MS.market) ? {
    score,
    level: regimeLevel(score),
    ar: REGIME_AR[regimeLevel(score)],
    at: m.at,
    parts: (Array.isArray(m.parts) ? m.parts : []).filter((p) => fin(p?.pts)).slice(0, 6).map((p) => ({ key: text(p.key, 20), pts: p.pts, text: text(p.text, 160) })),
  } : null;

  const words = Array.isArray(snap?.trends?.match) ? snap.trends.match : [];
  const hot = young(snap?.trends?.updatedAt, SHARE_MS.hot) && words.length ? words
    .filter((w) => Array.isArray(w) && typeof w[0] === 'string' && w[0].length >= 2 && w[0].length <= 80 && Array.isArray(w[1]) && fin(w[2]))
    .map(([term, sources, first]) => ({ term, key: term.replace(/ /g, ''), sources: sources.filter((x) => SRC_AR[x]), first, fresh: now - first <= TREND.freshMs, crypto: false, sample: null }))
    : null;

  const learned = snap?.outcomes?.learn;
  const weights = learned && typeof learned === 'object' && young(snap.at, SHARE_MS.weights)
    ? Object.fromEntries(['meme', 'launch', 'perp'].map((kind) => [kind, Object.fromEntries(Object.entries(learned[kind]?.weights || {}).filter(([, w]) => fin(w) && w >= WEIGHT_MIN && w <= WEIGHT_MAX))]))
    : null;

  const bundles = new Map();
  for (const [mint, b] of Object.entries(snap?.bundles || {})) {
    if (!isMint(mint) || !Array.isArray(b) || !fin(b[0]) || b[0] < 0 || b[0] > 100 || !(b[2] <= now + 5 * MIN)) continue;
    const left = fin(b[1]) && b[1] >= 0 && b[1] <= 100 ? b[1] : b[0];
    bundles.set(mint, { bundled: left, bundleBought: b[0], snipers: NaN, at: b[2] });
  }
  return { regime, hot, weights, bundles, oddsFor: (kind, x) => oddsOf(snap?.outcomes, kind, x) };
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
