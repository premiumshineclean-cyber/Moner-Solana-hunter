// The Telegram bot: the token as people paste it, sending, buttons, one reader
// per bot, checking a pasted coin, and what each reply says.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './mock-api.js';
import { setFetch, relaxLimits } from '../docs/js/data/http.js';
import { telegramToken, tokenLooksRight, pieces, sendText } from '../monitor/telegramApi.mjs';
import { createCommandBot, commandReply, addressIn, HELP, KEYBOARD } from '../monitor/telegram.mjs';
import { setTelegramOwner, telegramPolling } from '../monitor/scan.mjs';
import { radarMessage, alertButtons } from '../monitor/live.mjs';
import { createHunter } from '../monitor/hunter.mjs';
import * as say from '../monitor/botText.mjs';
import { digestMessage } from '../monitor/watch.mjs';

relaxLimits();
setFetch(globalThis.createMockFetch());
const PASS = 'Gm1Pass111111111111111111111111111111111pump';
const TOKEN = '123456789:AAabcdefghijklmnopqrstuvwxyz0123456';
const quiet = { warn() {}, log() {} };
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

test('the token is read under its usual names, cleaned of what a paste adds', () => {
  assert.equal(telegramToken({}), '');
  assert.equal(telegramToken({ TELEGRAM_BOT_TOKEN: `  "${TOKEN}" ` }), TOKEN);
  assert.equal(telegramToken({ BOT_TOKEN: `bot${TOKEN}` }), TOKEN);
  assert.equal(telegramToken({ TELEGRAM_TOKEN: 'b', BOT_TOKEN: 'c' }), 'b', 'the more specific name wins');
  assert.equal(telegramToken({ TELEGRAM_BOT_TOKEN: '   ', BOT_TOKEN: TOKEN }), TOKEN, 'an empty one is skipped');
  assert.equal(tokenLooksRight(TOKEN), true);
  for (const bad of ['', 'test', '@MyBot', '123:short', `${TOKEN} x`]) assert.equal(tokenLooksRight(bad), false, bad);
});

test('a long message is cut between lines and its buttons go with the last piece', async () => {
  const lines = Array.from({ length: 300 }, (_, i) => `line ${i} ${'x'.repeat(20)}`).join('\n');
  const parts = pieces(lines);
  assert.ok(parts.length > 1 && parts.every((p) => p.length <= 4000));
  assert.equal(parts.join('\n'), lines, 'nothing is lost');
  assert.deepEqual(pieces('y'.repeat(9000)).map((p) => p.length), [4000, 4000, 1000], 'a line with no end is cut anyway');
  const sent = [];
  const r = await sendText('t', '1', lines, { markup: { k: 1 }, fetchImpl: async (u, init) => { sent.push(JSON.parse(init.body)); return json({ ok: true }); } });
  assert.equal(r.ok, true);
  assert.deepEqual(sent.map((m) => Boolean(m.reply_markup)), sent.map((_, i) => i === sent.length - 1));
});

test('asked to slow down, it waits once; a refusal is reported without the token', async () => {
  const waits = [];
  const answers = [json({ ok: false, parameters: { retry_after: 7 } }, 429), json({ ok: true })];
  const ok = await sendText('t', '1', 'hi', { wait: async (ms) => { waits.push(ms); }, fetchImpl: async () => answers.shift() });
  assert.equal(ok.ok, true);
  assert.deepEqual(waits, [7000]);
  const no = await sendText(TOKEN, '1', 'hi', { fetchImpl: async () => json({ ok: false, description: 'Forbidden: bot was blocked by the user' }, 403) });
  assert.deepEqual([no.ok, no.status], [false, 403]);
  assert.match(no.why, /blocked/);
  assert.ok(!JSON.stringify(no).includes(TOKEN));
});

test('buttons, commands and pasted addresses reach their answers', () => {
  const h = Object.fromEntries(['top', 'early', 'trends', 'market', 'paper', 'learn', 'status'].map((k) => [k, () => k]));
  h.coin = (a) => `coin ${a}`;
  const labels = KEYBOARD.keyboard.flat().map((b) => b.text);
  assert.deepEqual(labels.map((l) => commandReply(l, h)), ['top', 'early', 'trends', 'market', 'paper', 'learn', 'status']);
  assert.equal(commandReply('/EARLY@MonerBot now', h), 'early');
  assert.equal(commandReply(PASS, h), `coin ${PASS}`);
  assert.equal(commandReply(`شو رأيك ب ${PASS}؟`, h), `coin ${PASS}`);
  assert.equal(commandReply(`/coin ${PASS}`, h), `coin ${PASS}`);
  assert.equal(commandReply('/coin', h), HELP);
  assert.equal(commandReply('/start', h), HELP);
  assert.equal(addressIn(`https://pump.fun/coin/${PASS}`), PASS);
  assert.equal(addressIn(`https://dexscreener.com/solana/${PASS.toLowerCase()}?x=1`), PASS.toLowerCase(), 'their links are lower case');
  assert.equal(addressIn('nothing here'), '');
  for (const c of HELP.match(/\/\w+/g)) if (c !== '/coin') assert.notEqual(commandReply(c, h), HELP, c);
});

// Telegram, scripted: each getUpdates takes the next answer.
function telegram(script) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const method = url.split('/').pop();
    calls.push({ method, body: JSON.parse(init.body) });
    if (method !== 'getUpdates') return json({ ok: true, result: {} });
    const next = script.shift();
    if (next) return json(next.body || { ok: true, result: next }, next.status || 200);
    return new Promise((_, no) => { init.signal.addEventListener('abort', () => no(new Error('aborted'))); }); // a poll with nothing to say
  };
  return { fetchImpl, calls, of: (m) => calls.filter((c) => c.method === m) };
}
const until = async (ok) => { for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 5)); };
const press = (id, from, chat, data) => ({ update_id: id, callback_query: { id: `q${id}`, from: { id: from }, message: { chat: { id: chat } }, data } });
const TAKEN = { status: 409, body: { ok: false, description: 'Conflict: terminated by other getUpdates request' } };

test('a new deploy overlapping the old one gets its bot back', async () => {
  const tg = telegram([TAKEN, TAKEN, [{ update_id: 1, message: { chat: { id: 7, type: 'private' }, text: 'hi' } }]]);
  const bot = createCommandBot({ token: TOKEN, handlers: {}, env: {}, fetchImpl: tg.fetchImpl, log: quiet, conflictWaitMs: 1 });
  bot.start();
  await until(() => bot.owner);
  assert.equal(bot.state, 'on');
  assert.equal(telegramPolling(), true);
  bot.stop();
  assert.equal(telegramPolling(), false);
});

test('a bot another program keeps is given up, with a reason, and so is a refused token', async () => {
  const warned = [];
  const log = { warn: (m) => warned.push(m), log() {} };
  for (const [script, state, why] of [
    [[TAKEN, TAKEN, TAKEN], 'busy', /another program reads this bot/],
    [[{ status: 409, body: { description: "Conflict: can't use getUpdates method while webhook is active" } }], 'busy', /web address of another program/],
    [[{ status: 401, body: {} }], 'refused', /token was refused/],
  ]) {
    const tg = telegram([...script]);
    const bot = createCommandBot({ token: TOKEN, handlers: {}, env: {}, fetchImpl: tg.fetchImpl, log, conflictTries: 3, conflictWaitMs: 1 });
    bot.start();
    await until(() => bot.state === state);
    assert.equal(bot.state, state);
    assert.equal(tg.of('getUpdates').length, script.length, 'and the polling stops');
    assert.match(warned.at(-1), why);
    assert.ok(!warned.join().includes(TOKEN), 'the token is never printed');
    bot.stop();
  }
});

test('the check button answers its owner only, and a slow answer shows as typing', async () => {
  const tg = telegram([[press(1, 7, 7, `coin:${PASS}`), press(2, 8, 7, `coin:${PASS}`), press(3, 8, 8, `coin:${PASS}`), press(4, 7, 7, 'coin:../etc')]]);
  const asked = [];
  const bot = createCommandBot({ token: TOKEN, handlers: { coin: async (a) => { asked.push(a); return 'CHECKED'; } }, env: { TELEGRAM_CHAT_ID: ' 7 ' }, fetchImpl: tg.fetchImpl, log: quiet });
  bot.start();
  await until(() => tg.of('getUpdates').length >= 2);
  bot.stop();
  assert.deepEqual(asked, [PASS]);
  assert.deepEqual(tg.of('sendMessage').map((c) => [c.body.chat_id, c.body.text]), [['7', 'CHECKED']]);
  assert.equal(tg.of('sendChatAction').length, 1);
});

test('an alert on a coin carries its buttons, one on a story opens the trends page', () => {
  const a = { title: '🎯 X', body: 'visit evil.com', mint: PASS };
  assert.deepEqual(alertButtons(a, { polling: true }).inline_keyboard[0].map((b) => b.callback_data || b.url), [`coin:${PASS}`, `https://dexscreener.com/solana/${PASS}`]);
  assert.ok(`coin:${PASS}`.length <= 64, 'what Telegram allows');
  assert.equal(alertButtons(a).inline_keyboard[0].length, 1, 'no check button when nobody would answer it');
  assert.equal(alertButtons({ title: 'story' }), null);
  assert.ok(!radarMessage(a, '').includes('evil.com'), 'a name cannot plant a link');
  const m = radarMessage({ title: '🌅 story', body: 'b', path: 'trends' }, 'https://app.example/');
  assert.match(m, /https:\/\/app\.example\/#\/trends/);
  assert.ok(!/undefined|العنوان/.test(m));
  setTelegramOwner('-100123', true);
  assert.equal(telegramPolling(), false, 'a group is alerted but not answered');
  setTelegramOwner(null, false);
});

test('a pasted coin is judged on the spot, from its address or its pair', async () => {
  const filled = [];
  const bundles = { fill: async (m) => { filled.push(...m); }, facts: () => null, recent: () => ({}) };
  const h = createHunter({ radar: null, dir: null, feeds: [], bundles, log: quiet });
  const text = await h.replies.coin(PASS);
  assert.match(text, /GMPASS/);
  assert.match(text, /\/100/);
  assert.match(text, /مناسبة للدخول|غير مناسبة حالياً|عالية المخاطر/);
  assert.match(text, /وقف/);
  assert.match(text, /ليست نصيحة مالية/);
  assert.deepEqual(filled, [PASS], 'its first block is read first');
  assert.match(await h.replies.coin('9'.repeat(44)), /ما لقيت هالعملة/);
});

const P = (over = {}) => ({
  kind: 'meme', title: 'GOOD', score: 61, parts: [{ key: 'a', pts: 8, label: 'سيولة قوية' }, { key: 'b', pts: -4, label: 'عمرها ساعة' }], limits: [],
  verdict: { key: 'enter', ar: 'مناسبة للدخول', why: [], need: '' }, confidence: { pct: 80, missing: ['الحاملين'] }, risk: { ar: 'عالية' }, explosive: { score: 70, ar: 'عالية', why: [] },
  levels: { entry: 1, lo: 0.9, hi: 1.1, stop: 0.7, stopPct: 30, targets: [{ px: 2 }] }, odds: null, ...over,
});
const snap = (list, over = {}) => ({ at: 1000, picks: { list, compare: [] }, market: null, trends: {}, ...over });

test('/top says plainly when nothing is strong, and why each one is where it is', () => {
  assert.match(say.topText(snap([])), /ما في صفقة بتستاهل هلق[\s\S]*الانتظار كمان قرار/);
  const strong = say.topText(snap([P()]));
  assert.match(strong, /أقوى الصفقات هلق/);
  assert.match(strong, /✅ مناسبة للدخول/);
  assert.match(strong, /الثقة 80% · قابلية الانفجار عالية \(70\) · المخاطرة عالية/);
  assert.match(strong, /ادخل بين 0\.9 و1\.1 · وقف 0\.7 \(30\.0%\)/);
  assert.match(strong, /＋ سيولة قوية[\s\S]*－ عمرها ساعة[\s\S]*ناقص: الحاملين/);
  const weak = say.topText(snap([P({ score: 48, verdict: { key: 'wait', ar: 'غير مناسبة حالياً', why: [], need: 'استنى تصحيح' }, limits: [{ key: 'stage', text: 'السعر بعيد عن الدخول' }] })]));
  assert.match(weak, /ولا صفقة قوية هلق: أعلى تقييم 48\/100/);
  assert.match(weak, /⏳ غير مناسبة حالياً — استنى تصحيح[\s\S]*⚠️ السعر بعيد عن الدخول/);
  assert.match(say.topText(snap([P({ odds: { n: 40, upPct: 31.6 } })])), /بهالدرجة نجح 32% من 40 قبلها/);
});

const story = (over = {}) => ({
  name: 'Golden Ferret', kindAr: 'حيوان', level: 'strong', heat: { score: 76, ar: 'مشتعل', dir: 'up' }, p: { h1: 22, h6: 50, h24: 65 }, coins: { n: 0 },
  confidence: { pct: 65, ar: 'متوسطة', holds: [] }, why: ['منتشر بـ4 مصادر'], tickers: ['FERRET'], ...over,
});

test('/early states the chance and its record, and does not dress up a weak list', () => {
  const t = (list, over = {}) => say.earlyText(snap([], { trends: { early: { known: true, list, record: { n: 12, hit: 5 }, ...over } } }));
  assert.match(t([story()]), /إشارات مبكرة قوية[\s\S]*ساعة 22% · 6 ساعات 50% · يوم 65%[\s\S]*5 من 12/);
  assert.match(t([story({ level: 'watch' })]), /ما في إشارة مبكرة قوية هلق[\s\S]*للمراقبة بس/);
  assert.ok(!/Golden/.test(t([story({ level: 'weak' })])), 'a weak one is not shown');
  assert.match(t([story({ p: null, coins: { n: 3 } })]), /انطلقت عليه 3 عملات/);
  assert.match(t([], { known: false }), /ما في موضوع بيستاهل[\s\S]*عم يتعلّم/);
});

test('/market, /paper and /learn answer before there is anything to show', () => {
  const h = createHunter({ radar: null, dir: null, feeds: [], log: quiet });
  assert.match(h.replies.market(), /ما قدرنا نقرأ السوق/);
  assert.match(h.replies.paper(), /ولا صفقة مسكّرة لسا/);
  assert.match(h.replies.learn(), /ولا نتيجة كاملة[\s\S]*الأوزان لسا الأصلية/);
  for (const k of ['top', 'early', 'trends', 'market', 'paper', 'learn', 'status']) assert.ok(!/undefined|NaN|null|\[object/.test(h.replies[k]()), k);
});

test('the daily summary carries the server\'s own record', () => {
  const extra = say.digestLines(snap([P()], { paper: { spot: { stats: { n: 4, winRate: 50 } } }, market: { ar: 'السوق محايد' }, trends: { early: { list: [story()] } }, outcomes: { kinds: { meme: { all: { n: 30, upPct: 20 } } } } }));
  const m = digestMessage({ perps: { results: [] }, state: {}, now: 1_800_000_000_000, extra });
  assert.match(m, /أعلى تقييم هلق: GOOD 61\/100[\s\S]*السوق محايد[\s\S]*4 صفقات مسكّرة، ربح 50%[\s\S]*من كل 30 ميم انحكم عليها نجح 20%[\s\S]*«Golden Ferret» 65%/);
});
