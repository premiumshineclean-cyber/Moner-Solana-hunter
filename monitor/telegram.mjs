// The watcher's Telegram commands: /top, /paper, /trends, /status, /help. Only
// the owner gets answers: TELEGRAM_CHAT_ID when set, otherwise the first
// private chat that writes to the bot, remembered on the server's disk. Anyone
// else is ignored without a reply. It reads messages by long polling; Telegram
// lets one program read a bot, so if another one does (error 409) the
// commands stop and alerts keep going out.
import { join } from 'node:path';
import { readJson, writeJson } from './store.mjs';
import { setTelegramOwner } from './scan.mjs';

export const HELP = [
  'أوامر صياد مونير:',
  '/top — أقوى 3 صفقات هلق وليش، مع جدول الرافعة',
  '/paper — نتيجة الصفقات الوهمية على السيرفر',
  '/trends — الترندات العالمية والعملات اللي انطلقت عليها',
  '/status — حالة السيرفر والتعلّم الذاتي',
  'البوت ما بينفّذ ولا صفقة، ومعلوماته تعليمية وليست نصيحة مالية.',
].join('\n');

const COMMANDS = [
  { command: 'top', description: 'أقوى الصفقات هلق وليش' },
  { command: 'paper', description: 'نتيجة الصفقات الوهمية' },
  { command: 'trends', description: 'الترندات العالمية' },
  { command: 'status', description: 'حالة السيرفر' },
  { command: 'help', description: 'الأوامر' },
];

export function commandReply(text, handlers) {
  const cmd = String(text || '').trim().split(/\s+/)[0].split('@')[0].toLowerCase();
  if (cmd === '/top') return handlers.top();
  if (cmd === '/paper') return handlers.paper();
  if (cmd === '/trends') return handlers.trends();
  if (cmd === '/status') return handlers.status();
  return HELP;
}

export function createCommandBot({ token, dir = null, handlers, env = process.env, fetchImpl = (...a) => globalThis.fetch(...a), log = console, pollTimeoutS = 25 } = {}) {
  const file = dir ? join(dir, 'telegram.json') : null;
  const st = (file && readJson(file, null)) || { owner: null, offset: 0 };
  if (env.TELEGRAM_CHAT_ID) st.owner = String(env.TELEGRAM_CHAT_ID);
  let stopped = false;
  let ctrl = null;
  const save = () => { if (file) try { writeJson(file, st); } catch { /* next time */ } };

  async function api(method, body, timeoutMs = 15000) {
    ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctrl.signal,
      });
      const data = await res.json().catch(() => ({}));
      return { status: res.status, data };
    } finally {
      clearTimeout(timer);
    }
  }

  const reply = (chat, text) => api('sendMessage', { chat_id: chat, text, disable_web_page_preview: true }).catch(() => null);

  async function handle(msg) {
    if (!msg?.chat || msg.chat.type !== 'private' || typeof msg.text !== 'string') return;
    const chat = String(msg.chat.id);
    if (!st.owner) {
      st.owner = chat;
      setTelegramOwner(chat, true);
      save();
      await reply(chat, `تم ربط البوت بحسابك ✅ من هلق التنبيهات بتوصلك هون.\n\n${HELP}`);
      return;
    }
    if (chat !== st.owner) return;
    let text;
    try { text = commandReply(msg.text, handlers); } catch (e) { text = `صار خطأ: ${e.message}`; }
    await reply(chat, text.slice(0, 4000));
  }

  async function loop() {
    let wait = 1000;
    while (!stopped) {
      let r;
      try {
        r = await api('getUpdates', { offset: st.offset, timeout: pollTimeoutS, allowed_updates: ['message'] }, (pollTimeoutS + 10) * 1000);
      } catch {
        if (stopped) return;
        await new Promise((x) => setTimeout(x, wait));
        wait = Math.min(wait * 2, 60_000);
        continue;
      }
      if (r.status === 409) {
        log.warn('Telegram: another program reads this bot (409). Commands are off; alerts still go out. Give the watcher a bot of its own.');
        setTelegramOwner(st.owner, false);
        return;
      }
      if (r.status === 401 || r.status === 404) {
        log.warn('Telegram: the bot token was refused. Commands are off.');
        setTelegramOwner(st.owner, false);
        return;
      }
      wait = 1000;
      for (const u of r.data?.result || []) {
        st.offset = Math.max(st.offset, u.update_id + 1);
        try { await handle(u.message); } catch (e) { log.warn(`Telegram command failed: ${e.message}`); }
      }
      if (r.data?.result?.length) save();
    }
  }

  return {
    start() {
      setTelegramOwner(st.owner, true);
      api('setMyCommands', { commands: COMMANDS }).catch(() => null);
      loop().catch((e) => log.warn(`Telegram loop stopped: ${e.message}`));
    },
    stop() {
      stopped = true;
      try { ctrl?.abort(); } catch { /* already done */ }
      setTelegramOwner(st.owner, false);
    },
    get owner() { return st.owner; },
    handle,
  };
}
