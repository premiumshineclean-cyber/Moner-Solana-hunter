// Giving the running server its Telegram bot from a phone, without opening the
// server's dashboard. While it has no token, /connect is a small page that takes
// one. The page works only with the code the server writes in its own log; the
// code travels after the # of the link, the part a browser keeps to itself, and
// is good for one bot. The token is checked with Telegram, kept on the server's
// disk, and never logged or sent back. A token in the server's variables wins
// over the one kept here.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { readJson, writeJson } from './store.mjs';
import { callTelegram, envToken, keepToken, telegramToken, tokenIn } from './telegramApi.mjs';
import { connectPage, PAGE_HEADERS } from './connectPage.mjs';

const MAX_BODY = 4096;
const digest = (s) => createHash('sha256').update(String(s)).digest();

// The body as text, or null when it is longer than a pasted message can be.
const readBody = (req) => new Promise((done) => {
  let text = '';
  req.setEncoding('utf8');
  req.on('data', (c) => { if (text.length <= MAX_BODY) text += c; });
  req.on('end', () => done(text.length > MAX_BODY ? null : text));
  req.on('error', () => done(null));
});

export function createConnect({ dir, env = process.env, onToken = () => {}, log = console, now = () => Date.now(), fetchImpl } = {}) {
  const file = join(dir, 'telegram-token.json');
  let code = '';
  let busy = false;

  // Opens the page with a new code; the link to it goes to the log only.
  function open() {
    if (envToken(env)) return;
    code = randomBytes(16).toString('base64url');
    log.log(`telegram: to connect a bot from a phone, open ${env.RAILWAY_PUBLIC_DOMAIN ? `https://${env.RAILWAY_PUBLIC_DOMAIN}` : ''}/connect#${code}`);
  }

  // One try with a code and a pasted token: the status and the answer.
  async function take({ code: given = '', token: pasted = '' }) {
    if (!code) return [409, { error: 'connected' }];
    if (!timingSafeEqual(digest(given), digest(code))) return [403, { error: 'code' }];
    const token = tokenIn(pasted);
    if (!token) return [400, { error: 'format' }];
    if (busy) return [409, { error: 'busy' }];
    busy = true;
    try {
      const me = await callTelegram(token, 'getMe', {}, { fetchImpl }).catch(() => null);
      if (me?.status === 401 || me?.status === 404) return [400, { error: 'refused' }];
      const name = String(me?.data?.result?.username || '');
      if (me?.status !== 200 || !/^\w{4,40}$/.test(name)) return [502, { error: 'telegram' }];
      writeJson(file, { token, at: now() }, 0o600);
      keepToken(token);
      code = '';
      onToken();
      return [200, { bot: name }];
    } finally {
      busy = false;
    }
  }

  async function handle(req, res, head) {
    const send = (status, type, text) => {
      res.writeHead(status, { ...head, ...PAGE_HEADERS, 'Content-Type': `${type}; charset=utf-8`, 'Content-Length': Buffer.byteLength(text), ...(status === 405 ? { Allow: 'GET, HEAD, POST' } : {}) });
      res.end(req.method === 'HEAD' ? undefined : text);
    };
    const json = (status, value) => send(status, 'application/json', JSON.stringify(value));
    if (req.method === 'GET' || req.method === 'HEAD') return send(200, 'text/html', connectPage(Boolean(code)));
    if (req.method !== 'POST') return json(405, { error: 'method' });
    if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return json(415, { error: 'type' });
    const text = await readBody(req);
    if (text === null) return json(413, { error: 'size' });
    let body = null;
    try { body = JSON.parse(text); } catch { /* answered below */ }
    if (!body || typeof body !== 'object') return json(400, { error: 'format' });
    return json(...await take(body));
  }

  if (!envToken(env)) keepToken(tokenIn(readJson(file, null)?.token));
  if (!telegramToken(env)) open();
  return { handle, open, get isOpen() { return Boolean(code); } };
}
