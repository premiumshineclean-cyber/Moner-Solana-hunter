// Shared HTTP layer: timeouts, retries with backoff, per-source pacing,
// short-lived caching and a health record for each data source.

let fetchImpl = (...a) => globalThis.fetch(...a);
export const setFetch = (fn) => { fetchImpl = fn; };

export const health = {};
const listeners = new Set();
export const onHealth = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

function record(source, ok, extra = {}) {
  const h = (health[source] ||= { ok: 0, fail: 0, lastOk: null, lastError: null, lastErrorAt: null, latencyMs: null });
  if (ok) { h.ok += 1; h.lastOk = Date.now(); h.latencyMs = extra.latencyMs ?? h.latencyMs; }
  else { h.fail += 1; h.lastError = extra.error || 'error'; h.lastErrorAt = Date.now(); }
  for (const fn of listeners) fn(source, h);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Token bucket in "weight" units refilled per minute, plus a minimum spacing.
export class Limiter {
  constructor({ perMinute = 60, minIntervalMs = 0 } = {}) {
    this.capacity = perMinute;
    this.tokens = perMinute;
    this.perMs = perMinute / 60000;
    this.minIntervalMs = minIntervalMs;
    this.last = 0;
    this.queue = Promise.resolve();
  }

  take(weight = 1) {
    const run = async () => {
      for (;;) {
        const now = Date.now();
        this.tokens = Math.min(this.capacity, this.tokens + (now - (this.refilled || now)) * this.perMs);
        this.refilled = now;
        const spacing = this.last + this.minIntervalMs - now;
        if (this.tokens >= Math.min(weight, this.capacity) && spacing <= 0) {
          this.tokens -= weight;
          this.last = now;
          return;
        }
        const need = Math.max(spacing, (Math.min(weight, this.capacity) - this.tokens) / this.perMs);
        await sleep(Math.min(Math.max(need, 25), 5000));
      }
    };
    const p = this.queue.then(run);
    this.queue = p.catch(() => {});
    return p;
  }
}

const limiters = {
  hyperliquid: new Limiter({ perMinute: 1000 }), // documented 1200 weight/min per IP; keep headroom
  dexscreener: new Limiter({ perMinute: 55, minIntervalMs: 150 }),
  dexscreenerPairs: new Limiter({ perMinute: 250, minIntervalMs: 100 }),
  geckoterminal: new Limiter({ perMinute: 20, minIntervalMs: 2500 }),
  rugcheck: new Limiter({ perMinute: 40, minIntervalMs: 400 }),
  jupiter: new Limiter({ perMinute: 50, minIntervalMs: 300 }),
  // The public RPC allows about 100 calls per 10 s per IP; keep well under it.
  solana: new Limiter({ perMinute: 90, minIntervalMs: 250 }),
  solanaCustom: new Limiter({ perMinute: 300, minIntervalMs: 100 }),
  ipfs: new Limiter({ perMinute: 60, minIntervalMs: 200 }),
  trench: new Limiter({ perMinute: 20, minIntervalMs: 1000 }),
  // CoinGecko's keyless API allows a few calls a minute; the app asks once per 30 min.
  coingecko: new Limiter({ perMinute: 10, minIntervalMs: 2000 }),
  // Trend feeds (Google, Hacker News, Wikipedia) and Reddit, read by the server.
  news: new Limiter({ perMinute: 30, minIntervalMs: 500 }),
  reddit: new Limiter({ perMinute: 6, minIntervalMs: 5000 }),
  other: new Limiter({ perMinute: 30, minIntervalMs: 200 }),
};

// Tests and offline runs: no pacing.
export function relaxLimits() {
  for (const l of Object.values(limiters)) { l.minIntervalMs = 0; l.capacity = 1e9; l.tokens = 1e9; l.perMs = 1e9; }
}

export class HttpError extends Error {
  constructor(message, status, source) {
    super(message);
    this.status = status;
    this.source = source;
  }
}

export async function fetchJSON(url, { source = 'other', limiter = source, method = 'GET', body, headers = {}, timeoutMs = 15000, retries = 2, weight = 1, as = 'json' } = {}) {
  let attempt = 0;
  for (;;) {
    await (limiters[limiter] || limiters.other).take(weight);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const started = Date.now();
    try {
      const res = await fetchImpl(url, {
        method,
        headers: body ? { 'Content-Type': 'application/json', ...headers } : headers,
        body: body ? JSON.stringify(body) : undefined,
        signal: ctrl.signal,
        ...(globalThis.document ? { cache: 'no-store', referrerPolicy: 'no-referrer', credentials: 'omit' } : {}),
      });
      if (!res.ok) {
        const err = new HttpError(`HTTP ${res.status}`, res.status, source);
        if ((res.status === 429 || res.status >= 500) && attempt < retries) throw err;
        record(source, false, { error: err.message });
        throw Object.assign(err, { final: true });
      }
      const data = as === 'text' ? await res.text() : await res.json();
      record(source, true, { latencyMs: Date.now() - started });
      return data;
    } catch (e) {
      if (e.final) throw e;
      if (attempt >= retries) {
        const msg = e.name === 'AbortError' ? 'timeout' : e.message || 'network error';
        record(source, false, { error: msg });
        throw e instanceof HttpError ? e : new HttpError(msg, 0, source);
      }
      attempt += 1;
      const wait = (e.status === 429 ? 4000 : 700) * 2 ** (attempt - 1) + Math.random() * 300;
      await sleep(wait);
    } finally {
      clearTimeout(timer);
    }
  }
}

export const fetchText = (url, opts = {}) => fetchJSON(url, { ...opts, as: 'text' });

const cache = new Map();
export function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  const now = Date.now();
  if (hit && (hit.pending || now - hit.at < ttlMs)) return hit.pending || Promise.resolve(hit.value);
  const pending = fn().then(
    (value) => { cache.set(key, { value, at: Date.now() }); return value; },
    (err) => { cache.delete(key); throw err; },
  );
  cache.set(key, { pending, at: now });
  return pending;
}
export const clearCache = () => cache.clear();
