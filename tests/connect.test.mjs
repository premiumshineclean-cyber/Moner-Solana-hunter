// Giving the running server its Telegram bot from a phone: monitor/connect.mjs.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, statSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApi } from '../monitor/api.mjs';
import { createConnect } from '../monitor/connect.mjs';
import { createCommandBot } from '../monitor/telegram.mjs';
import { keepToken, telegramToken, tokenIn } from '../monitor/telegramApi.mjs';

const tokenOf = (id) => `${id}:${'Ab-_1'.repeat(7)}`;
const TOKEN = tokenOf(123456789);
const FROM_BOTFATHER = `Done! Congratulations on your new bot.\n\nUse this token to access the HTTP API:\n${TOKEN}\nKeep your token secure and store it safely.`;

afterEach(() => keepToken(''));

const folder = () => mkdtempSync(join(tmpdir(), 'connect-'));
const saved = (dir) => join(dir, 'telegram-token.json');

function telegram(status = 200, result = { username: 'moner_test_bot' }) {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    if (status === 0) throw new Error(`no route to ${url}`);
    return new Response(JSON.stringify({ ok: status === 200, result }), { status });
  };
  return { fetchImpl, urls };
}

// A server with the page on it; `code` is the one in its log.
async function server(opts = {}) {
  const lines = [];
  const say = (...a) => lines.push(a.join(' '));
  const log = { log: say, warn: say };
  const dir = opts.dir || folder();
  const given = [];
  const connect = createConnect({ dir, env: {}, log, onToken: () => given.push(telegramToken({})), ...opts });
  const api = createApi({ snapshot: () => ({}), health: () => ({ ok: true }), connect, log });
  await new Promise((r) => api.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${api.address().port}/connect`;
  const code = () => lines.join('\n').match(/\/connect#([\w-]+)$/m)?.[1];
  const post = async (body, headers = { 'Content-Type': 'application/json' }) => {
    const res = await fetch(url, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
    return [res.status, await res.json()];
  };
  return { connect, dir, given, lines, url, code, post, close: () => api.close() };
}

test('a server with no bot takes one from a pasted message, once', async () => {
  const tg = telegram();
  const s = await server({ fetchImpl: tg.fetchImpl, env: { RAILWAY_PUBLIC_DOMAIN: 'watcher.example' } });
  try {
    assert.match(s.lines[0], /https:\/\/watcher\.example\/connect#[\w-]{22}$/);
    const code = s.code();
    assert.deepEqual(await s.post({ code, token: FROM_BOTFATHER }), [200, { bot: 'moner_test_bot' }]);
    assert.deepEqual(s.given, [TOKEN], 'the bot is started with it');
    assert.equal(telegramToken({}), TOKEN);
    assert.equal(statSync(saved(s.dir)).mode & 0o777, 0o600, 'only the server may read the file');
    assert.deepEqual(await s.post({ code, token: tokenOf(987654321) }), [409, { error: 'connected' }]);
    assert.equal(telegramToken({}), TOKEN, 'the link is good for one bot');
    assert.doesNotMatch(await (await fetch(s.url)).text(), /<form|<script/);
    assert.ok(!s.lines.join('\n').includes(TOKEN.split(':')[1]), 'the token is never logged');
  } finally {
    s.close();
  }
});

test('a wrong code, a wrong token or a silent Telegram changes nothing', async () => {
  const tries = [
    [telegram(), (code) => ({ code: `${code.slice(0, -1)}${code.endsWith('A') ? 'B' : 'A'}`, token: TOKEN }), [403, { error: 'code' }], 0],
    [telegram(), () => ({ token: TOKEN }), [403, { error: 'code' }], 0],
    [telegram(), (code) => ({ code, token: 'hello' }), [400, { error: 'format' }], 0],
    [telegram(401), (code) => ({ code, token: TOKEN }), [400, { error: 'refused' }], 1],
    [telegram(0), (code) => ({ code, token: TOKEN }), [502, { error: 'telegram' }], 1],
    [telegram(200, { username: '<b>x</b>' }), (code) => ({ code, token: TOKEN }), [502, { error: 'telegram' }], 1],
  ];
  for (const [tg, body, want, asked] of tries) {
    const s = await server({ fetchImpl: tg.fetchImpl });
    try {
      assert.deepEqual(await s.post(body(s.code())), want);
      assert.equal(tg.urls.length, asked, 'Telegram is asked only for the right code and a possible token');
      assert.equal(telegramToken({}), '');
      assert.equal(existsSync(saved(s.dir)), false);
      assert.deepEqual(s.given, []);
      assert.equal(s.connect.isOpen, true, 'the same link can be tried again');
      assert.ok(!s.lines.join('\n').includes(TOKEN.split(':')[1]));
    } finally {
      s.close();
    }
  }
});

test('only a small JSON message is read', async () => {
  const s = await server({ fetchImpl: telegram().fetchImpl });
  try {
    const good = { code: s.code(), token: TOKEN };
    assert.equal((await s.post(good, { 'Content-Type': 'text/plain' }))[0], 415);
    assert.equal((await s.post({ ...good, pad: 'x'.repeat(5000) }))[0], 413);
    for (const bad of ['{', 'null', '[]', '"x"', '{"code":{"a":1},"token":[1]}']) assert.ok([400, 403].includes((await s.post(bad))[0]), bad);
    assert.equal((await fetch(s.url, { method: 'DELETE' })).status, 405);
    assert.equal(telegramToken({}), '');
  } finally {
    s.close();
  }
});

test('the token survives a restart and gives way to the server variables', () => {
  const dir = folder();
  writeFileSync(saved(dir), JSON.stringify({ token: TOKEN, at: 1 }));
  const lines = [];
  const log = { log: (x) => lines.push(x), warn() {} };
  assert.equal(createConnect({ dir, env: {}, log }).isOpen, false);
  assert.equal(telegramToken({}), TOKEN);
  assert.equal(telegramToken({ TELEGRAM_BOT_TOKEN: 'from-variables' }), 'from-variables');
  keepToken('');
  const c = createConnect({ dir: folder(), env: { BOT_TOKEN: 'from-variables' }, log });
  c.open();
  assert.equal(c.isOpen, false, 'a server whose token is a variable never opens the page');
  assert.deepEqual(lines, []);
  writeFileSync(saved(dir), '{"token":"broken"}');
  assert.equal(createConnect({ dir, env: {}, log }).isOpen, true, 'a damaged file asks again');
});

test('a bot Telegram refuses opens the page again with a new code', async () => {
  const s = await server({ fetchImpl: telegram().fetchImpl });
  try {
    const first = s.code();
    await s.post({ code: first, token: TOKEN });
    const bot = createCommandBot({ token: TOKEN, handlers: {}, env: {}, fetchImpl: telegram(401).fetchImpl, log: { warn() {}, log() {} }, onRefused: s.connect.open });
    s.lines.length = 0;
    bot.start();
    for (let i = 0; i < 50 && !s.connect.isOpen; i++) await new Promise((r) => setTimeout(r, 5));
    bot.stop();
    assert.equal(bot.state, 'refused');
    assert.notEqual(s.code(), first);
    assert.equal((await s.post({ code: first, token: tokenOf(987654321) }))[0], 403);
    assert.equal((await s.post({ code: s.code(), token: tokenOf(987654321) }))[0], 200);
    assert.equal(telegramToken({}), tokenOf(987654321));
  } finally {
    s.close();
  }
});

test('a new bot is read from its first message, whatever the last one reached', async () => {
  const dir = folder();
  const offsets = async (token) => {
    const seen = [];
    const fetchImpl = async (url, init) => {
      if (!url.endsWith('/getUpdates')) return new Response('{"ok":true}');
      seen.push(JSON.parse(init.body).offset);
      await new Promise((r) => setTimeout(r, 2)); // a real poll waits; one that never does would starve this test
      return new Response(JSON.stringify({ ok: true, result: seen.length === 1 ? [{ update_id: 900, message: { chat: { id: 111, type: 'private' }, text: '/help' } }] : [] }));
    };
    const bot = createCommandBot({ token, dir, handlers: {}, env: {}, fetchImpl, log: { warn() {}, log() {} } });
    bot.start();
    for (let i = 0; i < 50 && seen.length < 2; i++) await new Promise((r) => setTimeout(r, 5));
    bot.stop();
    return seen.slice(0, 2);
  };
  assert.deepEqual(await offsets(tokenOf(1111111)), [0, 901]);
  assert.deepEqual(await offsets(tokenOf(1111111)), [901, 901], 'the same bot goes on where it stopped');
  assert.deepEqual(await offsets(tokenOf(2222222)), [0, 901], 'another bot starts over');
  assert.equal(JSON.parse(readFileSync(join(dir, 'telegram.json'), 'utf8')).owner, '111', 'and keeps its owner');
});

test('the page runs its own script and style and nothing else', async () => {
  const s = await server();
  try {
    const res = await fetch(s.url);
    const page = await res.text();
    const policy = res.headers.get('content-security-policy');
    for (const tag of ['script', 'style']) {
      const all = [...page.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g'))];
      assert.equal(all.length, 1);
      assert.ok(policy.includes(`${tag}-src 'sha256-${createHash('sha256').update(all[0][1]).digest('base64')}'`));
    }
    assert.match(policy, /default-src 'none'.*connect-src 'self'; form-action 'none'.*frame-ancestors 'none'/);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
    assert.ok(!page.includes(s.code()), 'the code is not in the page');
    assert.doesNotMatch(page, / on\w+=| style=/);
  } finally {
    s.close();
  }
});

test('a token is found alone, quoted or inside a message', () => {
  for (const text of [TOKEN, `"${TOKEN}"`, `bot${TOKEN}`, FROM_BOTFATHER]) assert.equal(tokenIn(text), TOKEN);
  for (const text of ['', null, '123:abc', `123456789:${'a'.repeat(80)}`]) assert.equal(tokenIn(text), '');
});
