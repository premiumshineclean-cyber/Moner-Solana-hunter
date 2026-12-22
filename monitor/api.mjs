// The watcher's read-only window: GET /health and GET /api/v1/snapshot, JSON,
// gzipped when asked. No account data and no secrets are in either; only the
// app's own origin may read them from a browser. Nothing can be changed here,
// except that a server with no Telegram bot takes one on /connect (connect.mjs).
import { createServer } from 'node:http';
import { gzipSync } from 'node:zlib';

export const ALLOWED_ORIGINS = ['https://premiumshineclean-cyber.github.io'];

export function createApi({ snapshot, health, connect = null, origins = ALLOWED_ORIGINS, perMinute = 120, cacheMs = 5000, now = () => Date.now(), log = console } = {}) {
  const hits = new Map();
  let cached = null;

  function limited(ip, t) {
    const h = hits.get(ip);
    if (!h || t >= h.reset) { hits.set(ip, { n: 1, reset: t + 60_000 }); return false; }
    h.n += 1;
    if (hits.size > 5000) for (const [k, v] of hits) if (t >= v.reset) hits.delete(k);
    return h.n > perMinute;
  }

  function body(path, t) {
    if (path === '/' || path === '/health') return health();
    if (path === '/api/v1/snapshot') {
      if (!cached || t - cached.at >= cacheMs) cached = { at: t, json: JSON.stringify(snapshot()) };
      return cached.json;
    }
    return undefined;
  }

  return createServer((req, res) => {
    const t = now();
    const origin = req.headers.origin;
    const head = {
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Resource-Policy': 'cross-origin',
    };
    if (origin && origins.includes(origin)) Object.assign(head, { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' });
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
    if (limited(ip, t)) {
      res.writeHead(429, { ...head, 'Retry-After': '60' });
      res.end();
      return;
    }
    if (connect && (req.url || '').split('?')[0] === '/connect') {
      connect.handle(req, res, { ...head, 'Cross-Origin-Resource-Policy': 'same-origin' }).catch((e) => {
        log.warn(`connect: ${e.message}`);
        if (!res.headersSent) res.writeHead(500, head);
        res.end();
      });
      return;
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { ...head, 'Access-Control-Allow-Methods': 'GET, HEAD', 'Access-Control-Max-Age': '600' });
      res.end();
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { ...head, Allow: 'GET, HEAD, OPTIONS' });
      res.end();
      return;
    }
    let out;
    try {
      const path = new URL(req.url || '/', 'http://local').pathname;
      out = body(path, t);
    } catch (e) {
      log.warn(`api: ${e.message}`);
      res.writeHead(500, { ...head, 'Content-Type': 'application/json' });
      res.end('{"error":"server"}');
      return;
    }
    if (out === undefined) {
      res.writeHead(404, { ...head, 'Content-Type': 'application/json' });
      res.end('{"error":"not found"}');
      return;
    }
    const json = typeof out === 'string' ? out : JSON.stringify(out);
    const gz = /\bgzip\b/.test(String(req.headers['accept-encoding'] || '')) && json.length > 1024;
    const buf = gz ? gzipSync(json) : Buffer.from(json);
    res.writeHead(200, { ...head, 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': buf.length, ...(gz ? { 'Content-Encoding': 'gzip' } : {}) });
    res.end(req.method === 'HEAD' ? undefined : buf);
  });
}
