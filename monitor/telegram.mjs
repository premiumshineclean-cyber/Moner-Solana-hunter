// The watcher's Telegram bot: buttons and commands for what the server knows,
// and a full check of any coin whose address is pasted. Only the owner gets
// answers: TELEGRAM_CHAT_ID when set, otherwise the first private chat that
// writes to the bot, remembered on the server's disk. Anyone else is ignored
// without a reply. It reads messages by long polling, which Telegram allows to
// one program per bot: when another one holds it (error 409) this one waits and
// tries again, since a new deploy overlaps the old one for a while, then gives
// the commands up. Alerts keep going out. It never trades.
import { join } from 'node:path';
import { isMint } from '../docs/js/data/solana.js';
import { readJson, writeJson } from './store.mjs';
import { setTelegramOwner } from './scan.mjs';
import { callTelegram, sendText, tokenLooksRight } from './telegramApi.mjs';

const MENU = [
  { cmd: 'top', button: '🎯 أقوى الصفقات', description: 'أقوى 3 صفقات هلق وليش، مع جدول الرافعة' },
  { cmd: 'early', button: '🌅 إشارات مبكرة', description: 'مواضيع عم تسخن وما إلها عملة لسا' },
  { cmd: 'trends', button: '🌍 الترندات', description: 'الترندات العالمية والعملات اللي انطلقت عليها' },
  { cmd: 'market', button: '📊 السوق', description: 'حالة سولانا والسوق العام' },
  { cmd: 'paper', button: '📒 الصفقات الوهمية', description: 'نتيجة الصفقات الوهمية على السيرفر' },
  { cmd: 'learn', button: '🧠 شو تعلّم', description: 'شو طلع من كل درجة، والأوزان اللي تغيّرت' },
  { cmd: 'status', button: '🖥 حالة السيرفر', description: 'السيرفر والمصادر والذاكرة' },
];

export const HELP = [
  'أوامر صياد مونير:',
  ...MENU.map((m) => `/${m.cmd} — ${m.description}`),
  '',
  '🔎 لفحص أي عملة: ابعت عنوان عقدها، أو رابطها من DexScreener أو pump.fun.',
  '',
  'البوت ما بينفّذ ولا صفقة، ومعلوماته تعليمية وليست نصيحة مالية.',
].join('\n');

const COMMANDS = [...MENU.map((m) => ({ command: m.cmd, description: m.description })), { command: 'help', description: 'الأوامر' }];

export const KEYBOARD = {
  keyboard: MENU.reduce((rows, m, i) => { if (i % 2) rows[rows.length - 1].push({ text: m.button }); else rows.push([{ text: m.button }]); return rows; }, []),
  resize_keyboard: true,
  is_persistent: true,
};

// A coin's address in a message: alone, in a sentence, or inside a link.
export function addressIn(text) {
  const s = String(text || '');
  const link = s.match(/(?:dexscreener\.com\/solana|pump\.fun(?:\/coin)?|birdeye\.so\/(?:solana\/)?token|solscan\.io\/token|jup\.ag\/tokens)\/([A-Za-z0-9]{32,44})/i);
  if (link) return link[1];
  return (s.match(/[1-9A-HJ-NP-Za-km-z]{32,44}/g) || []).find(isMint) || '';
}

// The answer to a message, now or as a promise.
export function commandReply(text, handlers) {
  const s = String(text || '').trim();
  const cmd = s.startsWith('/') ? s.slice(1).split(/[\s@]/)[0].toLowerCase() : MENU.find((m) => m.button === s)?.cmd;
  const address = addressIn(s);
  if (address && handlers.coin && (!cmd || cmd === 'coin')) return handlers.coin(address);
  if (MENU.some((m) => m.cmd === cmd) && handlers[cmd]) return handlers[cmd]();
  return HELP;
}

export function createCommandBot({
  token, dir = null, handlers, env = process.env, fetchImpl = (...a) => globalThis.fetch(...a), log = console, pollTimeoutS = 25, conflictTries = 6, conflictWaitMs = 10_000, onRefused = () => {},
} = {}) {
  const file = dir ? join(dir, 'telegram.json') : null;
  const id = token.split(':')[0];
  const st = { owner: null, offset: 0, bot: id, ...(file && readJson(file, null)) };
  // Each bot numbers its messages on its own: where another one stopped would
  // make this one skip everything it is sent.
  if (st.bot !== id) Object.assign(st, { bot: id, offset: 0 });
  if (env.TELEGRAM_CHAT_ID) st.owner = String(env.TELEGRAM_CHAT_ID).trim();
  let stopped = false;
  let trouble = ''; // 'refused' | 'busy'
  let wake = null;
  const ctrl = new AbortController();
  const save = () => { if (file) try { writeJson(file, st); } catch { /* next time */ } };
  const pause = (ms) => (stopped ? Promise.resolve() : new Promise((r) => {
    const timer = setTimeout(r, ms);
    wake = () => { clearTimeout(timer); r(); };
  }));

  const api = (method, body, timeoutMs) => callTelegram(token, method, body, { timeoutMs, signal: ctrl.signal, fetchImpl });
  const reply = (chat, text, markup = null) => sendText(token, chat, text, { markup, signal: ctrl.signal, fetchImpl }).catch(() => null);

  async function answer(chat, ask) {
    let text;
    try {
      const got = commandReply(ask, handlers);
      if (typeof got?.then === 'function') api('sendChatAction', { chat_id: chat, action: 'typing' }).catch(() => null);
      text = await got;
    } catch (e) { text = `ما قدرت أجاوب: ${e.message}`; }
    await reply(chat, text, text === HELP ? KEYBOARD : null);
  }

  async function handle(msg) {
    if (!msg?.chat || msg.chat.type !== 'private' || typeof msg.text !== 'string') return;
    const chat = String(msg.chat.id);
    if (!st.owner) {
      st.owner = chat;
      setTelegramOwner(chat, true);
      save();
      await reply(chat, `تم ربط البوت بحسابك ✅ من هلق التنبيهات بتوصلك هون.\n\n${HELP}`, KEYBOARD);
      return;
    }
    if (chat === st.owner) await answer(chat, msg.text);
  }

  // The buttons under an alert.
  async function press(q) {
    if (!q?.id) return;
    const chat = String(q.message?.chat?.id ?? '');
    if (!st.owner || chat !== st.owner || String(q.from?.id) !== st.owner) return;
    api('answerCallbackQuery', { callback_query_id: q.id }).catch(() => null);
    const mint = String(q.data || '').match(/^coin:([1-9A-HJ-NP-Za-km-z]{32,44})$/)?.[1];
    if (mint) await answer(chat, mint);
  }

  const off = (why, text) => {
    trouble = why;
    log.warn(text);
    setTelegramOwner(st.owner, false);
  };

  async function loop() {
    let wait = 1000;
    let conflicts = 0;
    while (!stopped) {
      let r;
      try {
        r = await api('getUpdates', { offset: st.offset, timeout: pollTimeoutS, allowed_updates: ['message', 'callback_query'] }, (pollTimeoutS + 10) * 1000);
      } catch {
        if (stopped) return;
        await pause(wait);
        wait = Math.min(wait * 2, 60_000);
        continue;
      }
      if (stopped) return;
      if (r.status === 409) {
        conflicts += 1;
        if (/webhook/i.test(r.data?.description || '')) return off('busy', 'Telegram: this bot is set to send its messages to a web address of another program (409). Commands are off; alerts still go out. Give the watcher a bot of its own.');
        if (conflicts >= conflictTries) return off('busy', 'Telegram: another program reads this bot (409). Commands are off; alerts still go out. Give the watcher a bot of its own.');
        await pause(conflictWaitMs);
        continue;
      }
      if (r.status === 401 || r.status === 404) {
        off('refused', 'Telegram: the bot token was refused. Commands are off. Copy it again from @BotFather.');
        onRefused();
        return undefined;
      }
      if (r.status !== 200) {
        await pause(wait);
        wait = Math.min(wait * 2, 60_000);
        continue;
      }
      wait = 1000;
      conflicts = 0;
      for (const u of r.data?.result || []) {
        st.offset = Math.max(st.offset, u.update_id + 1);
        try { await (u.callback_query ? press(u.callback_query) : handle(u.message)); } catch (e) { log.warn(`Telegram command failed: ${e.message}`); }
      }
      if (r.data?.result?.length) save();
    }
  }

  return {
    start() {
      if (!tokenLooksRight(token)) log.warn('Telegram: the token does not look like one from @BotFather (numbers, a colon, then about 35 characters).');
      setTelegramOwner(st.owner, true);
      api('getMe').then((r) => { if (r.data?.result?.username) log.log?.(`telegram: @${r.data.result.username}${st.owner ? ', linked' : ', waiting: send it any message to link it'}`); }).catch(() => null);
      api('setMyCommands', { commands: COMMANDS }).catch(() => null);
      loop().catch((e) => log.warn(`Telegram loop stopped: ${e.message}`));
    },
    stop() {
      stopped = true;
      ctrl.abort();
      wake?.();
      setTelegramOwner(st.owner, false);
    },
    get owner() { return st.owner; },
    get state() { return trouble || (st.owner ? 'on' : 'waiting'); },
    handle,
  };
}
