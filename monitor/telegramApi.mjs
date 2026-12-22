// Talking to Telegram: which token, one call, and a message split to fit.
// The token is never printed: an error says what is wrong with it, not what it is.
const NAMES = ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_TOKEN', 'BOT_TOKEN'];
const MAX = 4000; // Telegram's limit is 4096 characters
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let kept = ''; // the token given to the running server (connect.mjs)

// The bot's token from the environment, under any of its usual names, without
// the quotes, spaces or "bot" that come along when it is pasted.
export function envToken(env = process.env) {
  for (const name of NAMES) {
    const v = String(env[name] || '').trim().replace(/^["'`]+|["'`]+$/g, '').replace(/^bot(?=\d)/i, '').trim();
    if (v) return v;
  }
  return '';
}

export const keepToken = (token) => { kept = token; };

// The token to use: the environment's, else the one the server was given.
export const telegramToken = (env = process.env) => envToken(env) || kept;

export const tokenLooksRight = (t) => /^\d{6,12}:[\w-]{30,60}$/.test(t);

// The token inside whatever was pasted: alone, or @BotFather's whole message.
export const tokenIn = (text) => String(text || '').match(/\d{6,12}:[\w-]{30,60}(?![\w-])/)?.[0] || '';

export async function callTelegram(token, method, body = {}, { timeoutMs = 15_000, signal, fetchImpl = (...a) => globalThis.fetch(...a) } = {}) {
  const limit = AbortSignal.timeout(timeoutMs);
  const res = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: signal ? AbortSignal.any([signal, limit]) : limit,
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

// A long message in pieces, cut between lines.
export function pieces(text, max = MAX) {
  const out = [];
  let left = String(text);
  while (left.length > max) {
    const at = left.lastIndexOf('\n', max);
    const cut = at > max / 2 ? at : max;
    out.push(left.slice(0, cut));
    left = left.slice(cut).replace(/^\n+/, '');
  }
  if (left) out.push(left);
  return out;
}

// Sends a text to a chat; buttons and keyboards go with its last piece. When
// Telegram asks to slow down it is waited for once.
export async function sendText(token, chat, text, { markup = null, wait = sleep, ...opts } = {}) {
  const parts = pieces(text);
  let last = { status: 0, data: {} };
  for (const [i, part] of parts.entries()) {
    const body = { chat_id: chat, text: part, disable_web_page_preview: true, ...(markup && i === parts.length - 1 ? { reply_markup: markup } : {}) };
    last = await callTelegram(token, 'sendMessage', body, opts);
    if (last.status === 429) {
      await wait(Math.min(30, Number(last.data?.parameters?.retry_after) || 3) * 1000);
      last = await callTelegram(token, 'sendMessage', body, opts);
    }
    if (last.status !== 200) return { ok: false, status: last.status, why: String(last.data?.description || '').slice(0, 120) };
  }
  return { ok: true, status: last.status, why: '' };
}
