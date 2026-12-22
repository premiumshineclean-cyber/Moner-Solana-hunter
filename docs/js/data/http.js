// Shared HTTP layer: timeouts, retries with backoff, per-source pacing, a
// pause for a source that keeps failing, short-lived caching that can fall back
// to the last good answer, and a health record for each data source.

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

// A source that failed this many requests in a row is left alone for a while,
// longer each time, so one outage does not hold every scan for its timeouts.
// Only sources asked once per coin need it.
const PAUSABLE = new Set(['rugcheck', 'jupiter', 'geckoterminal', 'dexscreener', 'coingecko', 'alternative.me']);
const PAUSE_AFTER = 4;
const pauses = new Map();
function noteOutage(source, failed) {
  if (!PAUSABLE.has(source)) return;
  if (!failed) { pauses.delete(source); return; }
  const p = pauses.get(source) || { fails: 0, until: 0 };
  p.fails += 1;
  if (p.fails >= PAUSE_AFTER) p.until = Date.now() + Math.min(5 * 60_000, 30_000 * 2 ** (p.fails - PAUSE_AFTER));
  pauses.set(source, p);
}
export const pausedUntil = (source) => {
  const p = pauses.get(source);
  return p && p.until > Date.now() ? p.until : 0;
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Token bucket in "weight" units refilled per minute, plus a minimum spacing.
// `burst` is how much may be spent at once; by default a minute's worth.
export class Limiter {
  constructor({ perMinute = 60, minIntervalMs = 0, burst = perMinute } = {}) {
    this.capacity = burst;
    this.tokens = burst;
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
  // GeckoTerminal's keyless API allows about 10 calls a minute (its page) or 5
  // (CoinGecko's docs): a couple at once, then one every 7.5 seconds.
  geckoterminal: new Limiter({ perMinute: 8, minIntervalMs: 1200, burst: 3 }),
  rugcheck: new Limiter({ perMinute: 40, minIntervalMs: 400 }),
  // Jupiter without a key: half a request a second; with one, 60 a minute.
  jupiter: new Limiter({ perMinute: 28, minIntervalMs: 1000, burst: 6 }),
  // The public RPC allows 40 calls of one method per 10 s per IP; stay under it.
  solana: new Limiter({ perMinute: 90, minIntervalMs: 280 }),
  // Reads nobody is waiting for (old coins' first blocks): out of the radar's way.
  solanaBack: new Limiter({ perMinute: 40, minIntervalMs: 500, burst: 10 }),
  solanaCustom: new Limiter({ perMinute: 300, minIntervalMs: 100 }),
  ipfs: new Limiter({ perMinute: 60, minIntervalMs: 200 }),
  trench: new Limiter({ perMinute: 20, minIntervalMs: 1000 }),
  // CoinGecko's keyless API allows a few calls a minute; the app asks once per 30 min.
  coingecko: new Limiter({ perMinute: 10, minIntervalMs: 2000 }),
  // Trend feeds (Google, Hacker News, Wikipedia) and Reddit, read by the server.
  news: new Limiter({ perMinute: 30, minIntervalMs: 500 }),
  reddit: new Limiter({ perMinute: 6, minIntervalMs: 5000 }),
  social: new Limiter({ perMinute: 12, minIntervalMs: 1500 }),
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
  if (pausedUntil(source)) throw Object.assign(new HttpError('المصدر متوقف مؤقتاً بعد ما فشل كم مرة', 0, source), { paused: true });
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
        // Browsers hide this header on most hosts; a server can read it.
        const after = Number(res.headers?.get?.('retry-after'));
        if (after > 0) err.retryAfterMs = Math.min(after * 1000, 30_000);
        if ((res.status === 429 || res.status >= 500) && attempt < retries) throw err;
        // "Not found" is an answer about one coin, not a failure of the source.
        if (res.status === 404) record(source, true, { latencyMs: Date.now() - started });
        else record(source, false, { error: err.message });
        noteOutage(source, res.status === 429 || res.status === 403 || res.status >= 500);
        throw Object.assign(err, { final: true });
      }
      const data = as === 'text' ? await res.text() : await res.json();
      record(source, true, { latencyMs: Date.now() - started });
      noteOutage(source, false);
      return data;
    } catch (e) {
      if (e.final) throw e;
      if (attempt >= retries) {
        const msg = e.name === 'AbortError' ? 'timeout' : e.message || 'network error';
        record(source, false, { error: msg });
        noteOutage(source, true);
        throw e instanceof HttpError ? e : new HttpError(msg, 0, source);
      }
      attempt += 1;
      const wait = Math.max(e.retryAfterMs || 0, (e.status === 429 ? 4000 : 700) * 2 ** (attempt - 1)) + Math.random() * 300;
      await sleep(wait);
    } finally {
      clearTimeout(timer);
    }
  }
}

export const fetchText = (url, opts = {}) => fetchJSON(url, { ...opts, as: 'text' });

// Answers are kept for `ttlMs`. With `keepMs`, a refresh that fails gives the
// last good answer while it is younger than that: old data with its own time on
// it (see `stamped`) is worth more than none, and counts for less.
const cache = new Map();
const lastGood = new Map();
const KEEP_ENTRIES = 400;

// A server runs for weeks: expired answers are dropped, or every coin ever
// looked at would stay in memory.
function sweep(now) {
  for (const [k, hit] of cache) if (!hit.pending && now - hit.at > hit.ttl) cache.delete(k);
  for (const [k, g] of lastGood) if (now - g.at > g.keepMs) lastGood.delete(k);
  while (lastGood.size > KEEP_ENTRIES) lastGood.delete(lastGood.keys().next().value);
}

export function cached(key, ttlMs, fn, { keepMs = 0 } = {}) {
  const hit = cache.get(key);
  const now = Date.now();
  if (hit && (hit.pending || now - hit.at < ttlMs)) return hit.pending || Promise.resolve(hit.value);
  if (cache.size > KEEP_ENTRIES) sweep(now);
  const pending = fn().then(
    (value) => {
      cache.set(key, { value, at: Date.now(), ttl: ttlMs });
      if (keepMs) lastGood.set(key, { value, at: Date.now(), keepMs });
      return value;
    },
    (err) => {
      cache.delete(key);
      const g = keepMs ? lastGood.get(key) : null;
      if (g && Date.now() - g.at <= keepMs) return g.value;
      throw err;
    },
  );
  cache.set(key, { pending, at: now, ttl: ttlMs });
  return pending;
}
export const cacheSize = () => cache.size;
export const clearCache = () => { cache.clear(); lastGood.clear(); pauses.clear(); };

// Marks an answer (and each row of a list) with the time it was read, so
// anything built from it later knows its age.
export function stamped(value, at = Date.now()) {
  const mark = (o) => { if (o && typeof o === 'object' && !Array.isArray(o)) Object.defineProperty(o, 'fetchedAt', { value: at, enumerable: true, configurable: true, writable: true }); };
  if (Array.isArray(value)) value.forEach(mark);
  else mark(value);
  return value;
}
