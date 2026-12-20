// Price history kept on the phone (IndexedDB), so after the first scan only
// the candles that closed since the previous one are downloaded. Hyperliquid
// serves at most the latest 5000 candles of a market.
import { intervalMs } from '../ta/mtf.js';

export const MAX_BARS = 5000;
const FIELDS = ['t', 'T', 'o', 'h', 'l', 'c', 'v', 'n'];

export const packRows = (rows) => rows.map((r) => FIELDS.map((k) => r[k]));
export const unpackRows = (rows) => (rows || []).map((a) => Object.fromEntries(FIELDS.map((k, i) => [k, a[i]])));

export function mergeCandles(oldRows, newRows, keep = MAX_BARS) {
  const m = new Map();
  for (const r of oldRows || []) m.set(r.t, r);
  for (const r of newRows || []) m.set(r.t, r);
  return [...m.values()].sort((a, b) => a.t - b.t).slice(-keep);
}

function idbBackend() {
  if (typeof indexedDB === 'undefined') return null;
  let opening = null;
  const open = () => (opening ||= new Promise((resolve, reject) => {
    const req = indexedDB.open('moner-candles', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('c');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => { opening = null; reject(req.error); };
  }));
  const run = async (mode, fn) => {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('c', mode);
      const req = fn(tx.objectStore('c'));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  };
  return {
    get: (key) => run('readonly', (s) => s.get(key)),
    put: (key, value) => run('readwrite', (s) => s.put(value, key)),
  };
}

let backend;
// null keeps nothing between scans (every scan downloads in full).
export function setCandleBackend(b) { backend = b; }
const currentBackend = () => (backend === undefined ? (backend = idbBackend()) : backend);

async function save(store, key, rows, complete, now) {
  if (!store) return;
  try { await store.put(key, { rows: packRows(rows), complete, at: now }); } catch { /* storage full or blocked: download again next time */ }
}

// fetchFn(coin, tf, count) → { candles (closed, oldest first), live }.
export async function loadHistory({ coin, tf, bars = MAX_BARS, fetchFn, now = Date.now(), store = currentBackend() }) {
  const key = `${coin}:${tf}`;
  const ms = intervalMs(tf);
  const want = Math.min(bars, MAX_BARS);
  let stored = null;
  if (store) { try { stored = await store.get(key); } catch { stored = null; } }
  const rows = unpackRows(stored?.rows);
  // A young market's stored history is all there is (`complete`), so it is
  // brought up to date like a full one.
  if (rows.length && (rows.length >= want || stored.complete)) {
    const last = rows[rows.length - 1].t;
    const missing = Math.ceil((now - last) / ms);
    if (missing < want) {
      const fresh = await fetchFn(coin, tf, Math.max(2, missing + 1));
      const first = fresh.candles[0]?.t;
      if (!fresh.candles.length || first <= last + ms) {
        const merged = mergeCandles(rows, fresh.candles, want);
        await save(store, key, merged, Boolean(stored.complete) && merged.length < want, now);
        return { candles: merged, live: fresh.live };
      }
    }
  }
  const full = await fetchFn(coin, tf, want);
  await save(store, key, full.candles, full.candles.length < want * 0.98, now);
  return full;
}
