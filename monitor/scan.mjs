#!/usr/bin/env node
// Round-the-clock monitor for GitHub Actions (.github/workflows/monitor.yml).
// Runs the same engines as the app, then sends NEW signals to Telegram and/or
// ntfy. It never trades and never needs a wallet.
//
//   node monitor/scan.mjs                         scan and send
//   node monitor/scan.mjs --dry-run               print messages instead of sending
//   node monitor/scan.mjs --dry-run --fixtures    offline run on test data
//
// Besides new signals it reports the result of every signal it sent (followed as
// a paper trade), sends a daily digest, and watches the positions of HL_ADDRESS.
//
// Secrets come from the environment only: TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID
// (optional: otherwise the first private chat that messages the bot is kept),
// NTFY_TOPIC (optional), HL_ADDRESS (optional: your Phantom EVM address, read
// only). APP_URL overrides the app link in messages.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanPerps } from '../docs/js/engines/perps.js';
import { scanMemes, chartRows, judgeRows, sortRows } from '../docs/js/engines/memes.js';
import { fearGreed, globalMarket } from '../docs/js/data/solana.js';
import { marketRegime } from '../docs/js/engines/regime.js';
import { perpPick } from '../docs/js/engines/picks.js';
import { setFetch, relaxLimits } from '../docs/js/data/http.js';
import { setCandleBackend } from '../docs/js/data/candleStore.js';
import { strategyBoard, pausedIds } from '../docs/js/engines/scoreboard.js';
import { fileBackend } from './candleFiles.mjs';
import { account, openOrders, mids, candles, userFills } from '../docs/js/data/hyperliquid.js';
import { roundTrips } from '../docs/js/engines/positions.js';
import { advanceTrades } from '../docs/js/engines/paper.js';
import { trackDelivered, collectOutcomes, settleOutcomes, digestDue, digestKey, digestMessage, positionAlerts, lossLimitAlert } from './watch.mjs';
import { strategyById, tfLabel } from '../docs/js/ta/strategies.js';
import * as f from '../docs/js/ui/format.js';
import { crowdFit, btcAgainst } from '../docs/js/engines/context.js';
import { dataDir, readJson, writeJson } from './store.mjs';
import { telegramToken, callTelegram, sendText } from './telegramApi.mjs';
import { defang } from './botText.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const QUALITY_RANK = { weak: 0, medium: 1, strong: 2 };
const SEEN_DAYS = 4;
const MAX_PER_RUN = 12;
const SEND_GAP_MS = 1100; // Telegram allows about one message a second to one chat
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function loadConfig() {
  return JSON.parse(readFileSync(resolve(here, 'config.json'), 'utf8'));
}

const loadState = (file) => readJson(file, null) || { seen: {} };
const saveState = (file, state) => writeJson(file, state);

export const stateFileOf = (env = process.env) => resolve(env.STATE_FILE || resolve(dataDir(env).dir, 'state.json'));

export function appUrl(env = process.env) {
  if (env.APP_URL) return env.APP_URL.replace(/\/?$/, '/');
  const [owner, name] = (env.GITHUB_REPOSITORY || '').split('/');
  return owner && name ? `https://${owner.toLowerCase()}.github.io/${name}/` : '';
}

function crowdText(side, crowd) {
  const fit = crowdFit(side, crowd);
  if (fit === 'with') return `⚠️ جهة ${side === 'long' ? 'الشراء' : 'البيع'} مزدحمة: التمويل ${Math.abs(crowd.apr).toFixed(0)}% سنوياً، والخروج ممكن يكون زحمة.`;
  if (fit === 'against') return `✓ عكس الجهة المزدحمة: بتقبض تمويل حوالي ${Math.abs(crowd.apr).toFixed(0)}% سنوياً.`;
  return '';
}

// The judgement in one line, for the messages.
const judgeLine = (j) => (j?.verdict ? `الدرجة ${j.score}/100 — ${j.verdict.ar} · الثقة بالبيانات ${j.confidence.pct}%` : '');

export function perpMessage(r, url, judge = null) {
  const s = r.signal;
  const p = r.plan;
  const e = r.evals[s.strategy];
  const sign = p.side === 'long' ? -1 : 1;
  return [
    `${p.side === 'long' ? '🟢' : '🔴'} إشارة جديدة: ${r.coin} ${f.SIDE_AR[p.side]}`,
    `${strategyById(s.strategy)?.name} — فريم ${tfLabel(r.tf)} — جودة ${f.QUALITY_AR[r.quality]}`,
    judgeLine(judge),
    `الدخول ${f.price(p.limitEntry ?? p.entry)} | الوقف ${f.price(p.stop)} (${f.pct(p.stopPct * sign, 2)})`,
    `الأهداف ${p.targets.map(f.price).join(' / ')}`,
    `رافعة آمنة حتى ${p.safeLeverage}× | التصفية على ${Math.round(p.leverage)}×: ${f.price(p.liq)}`,
    `الاختبار: ${f.count(e.all.n, f.TRADES)}، ${Math.round(e.all.winRate)}% ربح، ${f.r(e.all.expectancyR)} للصفقة بعد الرسوم`,
    e.pooled?.n ? `على كل الأسواق: ${f.count(e.pooled.n, f.TRADES)}، ${f.r(e.pooled.expectancyR)} للصفقة` : '',
    r.cluster?.members?.length > 1 ? `⚠️ نفس رهان ${r.cluster.members.filter((c) => c !== r.coin).join('، ')}: خذ وحدة بس (الأقوى ${r.cluster.pick}).` : '',
    crowdText(p.side, r.crowd),
    btcAgainst(p.side, r.btc) ? `⚠️ البيتكوين ${r.btc.high === 1 ? 'صاعد' : 'هابط'} على فريم ${tfLabel(r.btc.highTf)}: الصفقة عكس اتجاه السوق الكبير.` : '',
    url ? `${url}#/perp/${encodeURIComponent(r.coin)}` : '',
    'ليست نصيحة مالية.',
  ].filter(Boolean).join('\n');
}

export function memeMessage(r, url) {
  const p = r.plan;
  return [
    `🎯 ميم في منطقة دخول: ${defang(r.symbol)}`,
    judgeLine(r.judge),
    `الفحص: ${r.screen.ar.verdict}`,
    `القيمة السوقية ${f.usd(r.mcap)} | ساعة ${f.pct(r.chg.h1, 0)}`,
    p.zone ? `منطقة الدخول ${f.price(p.zone.lo)} - ${f.price(p.zone.hi)} | الوقف ${f.price(p.stop)}` : `الوقف ${f.price(p.stop)}`,
    r.judge?.explosive ? `قابلية الانفجار: ${r.judge.explosive.ar} (${r.judge.explosive.score}/100)` : '',
    'عند 2x اسحب رأس مالك.',
    `https://dexscreener.com/solana/${r.pairAddress}`,
    url ? `${url}#/meme/${encodeURIComponent(r.mint)}` : '',
    'ليست نصيحة مالية.',
  ].filter(Boolean).join('\n');
}

export const perpKey = (r) => `perp|${r.coin}|${r.signal.strategy}|${r.signal.time}`;

// Charts for the scan's best coins (engines/memes.js), so each has an entry zone.
export const chartMemes = (memes, settings = {}, limit = 10) => chartRows(memes?.rows, settings, { limit });

// New perp signals and meme entries not sent before. Read-only: the caller marks
// what was actually delivered, so a failed send is retried on the next run.
// With `onlySuitable` a judged signal goes out only when it suits an entry now;
// the others are still followed on paper, so the choice can be checked.
export function collectMessages({ perps, memes, config, state, url, now = Date.now(), judgeOf = () => null }) {
  const seen = state.seen || {};
  const out = [];
  const suits = (j) => !config.onlySuitable || !j?.verdict || j.verdict.key === 'enter';
  for (const r of perps?.results || []) {
    const s = r.signal;
    if (!s || s.status !== 'valid' || !r.plan) continue;
    if ((QUALITY_RANK[r.quality] ?? 0) < (QUALITY_RANK[config.minQuality] ?? 1)) continue;
    const key = perpKey(r);
    const j = judgeOf(r);
    if (!seen[key] && suits(j)) out.push({ key, text: perpMessage(r, url, j) });
  }
  for (const r of memes?.rows || []) {
    if (!config.memeLevels.includes(r.screen?.level) || r.plan?.stage !== 'zone' || !suits(r.judge)) continue;
    const key = `meme|${r.mint}|${new Date(now).toISOString().slice(0, 10)}`;
    if (!seen[key]) out.push({ key, text: memeMessage(r, url) });
  }
  return out;
}

export function markSeen(state, keys, now = Date.now()) {
  const seen = state.seen || (state.seen = {});
  for (const k of keys) seen[k] = now;
  const cutoff = now - SEEN_DAYS * 86400000;
  for (const [k, t] of Object.entries(seen)) if (t < cutoff) delete seen[k];
}

// The chat the server's command bot linked (monitor/telegram.mjs). While that
// bot polls for messages, nothing else may call getUpdates: Telegram allows
// one reader per bot, and a second one would take its messages.
const tg = { owner: null, polling: false };
export function setTelegramOwner(owner, polling = tg.polling) {
  tg.owner = owner ? String(owner) : null;
  tg.polling = Boolean(polling);
}

// The chat that may receive alerts: TELEGRAM_CHAT_ID when set, otherwise the
// first private chat that messaged the bot, remembered in the state so a
// stranger who finds the bot later cannot take the alerts over.
async function telegramChatId(token, state) {
  if (process.env.TELEGRAM_CHAT_ID) return process.env.TELEGRAM_CHAT_ID.trim();
  if (state.telegramChatId) return state.telegramChatId;
  if (tg.owner) {
    state.telegramChatId = tg.owner;
    return tg.owner;
  }
  if (tg.polling) return null;
  const res = await callTelegram(token, 'getUpdates').then((x) => x.data).catch(() => ({}));
  const chat = (res.result || []).map((u) => (u.message || u.edited_message)?.chat).find((c) => c?.type === 'private');
  if (!chat) return null;
  state.telegramChatId = String(chat.id);
  return state.telegramChatId;
}

// Whether a button under a message would be answered: the bot is reading, and
// its owner is a person, not a group.
export const telegramPolling = () => tg.polling && Number(tg.owner) > 0;

// `markup` is Telegram's own shape for the buttons under a message.
export async function deliver(text, state, { markup = null } = {}) {
  let ok = false;
  const token = telegramToken();
  if (token) {
    const chat = await telegramChatId(token, state);
    if (!chat) console.warn('Telegram: no chat yet. Open your bot in Telegram and send it any message.');
    else {
      const res = await sendText(token, chat, text, { markup }).catch((e) => ({ ok: false, status: 0, why: e.name }));
      if (res.ok) ok = true; else console.warn('Telegram send failed', res.status, res.why);
    }
  }
  if (process.env.NTFY_TOPIC) {
    const res = await fetch(`https://ntfy.sh/${encodeURIComponent(process.env.NTFY_TOPIC)}`, { method: 'POST', body: text }).catch(() => null);
    if (res?.ok) ok = true; else console.warn('ntfy send failed', res?.status);
  }
  return ok;
}

// `hooks` come from the always-on watcher: `enrich` reads first blocks from the
// chain (monitor/bundles.mjs), `context` gives the learned weights, the hot
// world trends and the leverage trades' paper record.
export async function main(argv, hooks = {}) {
  const args = new Set(argv);
  const dry = args.has('--dry-run');
  const fixtures = args.has('--fixtures');
  const stateFile = stateFileOf();
  const config = loadConfig();
  if (fixtures) {
    await import('../tests/mock-api.js');
    relaxLimits();
    setFetch(globalThis.createMockFetch());
  }
  const now = Date.now();
  const url = appUrl();
  const state = fixtures ? { seen: {} } : loadState(stateFile);
  // Candle history is kept next to the state, so each run fetches only new bars.
  setCandleBackend(fixtures ? null : fileBackend(resolve(dirname(stateFile), 'candles')));
  // A strategy whose followed signals lost money after enough trades is paused
  // here too, unless config.perps.strategyOverride turns it back on.
  const paused = [...pausedIds(strategyBoard({ paper: state.ledger || [], overrides: config.perps.strategyOverride || {} }))];
  let perps = null;
  let memes = null;
  const mood = Promise.all([fearGreed().catch(() => null), globalMarket().catch(() => null)]);
  try {
    perps = await scanPerps({ settings: { ...config.perps, paused }, onProgress: (m) => console.log(m) });
  } catch (e) { console.warn('perps scan failed:', e.message); }
  const [fng, global] = await mood;
  const regime = marketRegime({ perps: perps?.results, fng, global, at: perps?.at });
  if (regime) console.log(`market: ${regime.level} ${regime.score}`);
  const ctx = { regime, ...(hooks.context?.() || {}) };
  if (config.memes.enabled) {
    try {
      memes = await scanMemes({ settings: { ...config.memes, rpcUrl: process.env.SOLANA_RPC_URL || '' }, onProgress: (m) => console.log(m), enrich: hooks.enrich || null, ctx });
      console.log(`charted ${await chartMemes(memes, config.memes)} meme(s)`);
      judgeRows(memes.rows, ctx);
      sortRows(memes.rows);
    } catch (e) { console.warn('meme scan failed:', e.message); }
  }
  if (!perps && !memes) process.exitCode = 1;
  // Earlier signals walk forward first, so a finished one is reported in this run.
  if (state.tracked?.length) {
    try { await advanceTrades(state.tracked, { now, fetchCandles: candles }); } catch (e) { console.warn('follow-up failed:', e.message); }
  }

  // Order matters when a run has more than MAX_PER_RUN messages: risk first.
  const items = [];
  let positions = null;
  const address = (process.env.HL_ADDRESS || (fixtures ? '0x' + '1'.repeat(40) : '')).trim();
  if (address && !/^0x[0-9a-fA-F]{40}$/.test(address)) console.warn('HL_ADDRESS is not a 0x address: positions skipped.');
  else if (address) {
    let acc = null;
    try {
      let orders;
      let px;
      [acc, orders, px] = await Promise.all([account(address), openOrders(address), mids()]);
      const analyses = Object.fromEntries((perps?.results || []).map((r) => [r.coin, r]));
      positions = positionAlerts({ account: acc, orders, mids: px, prev: state.pos, seen: state.seen || {}, now, config: config.positions, url, analyses });
      items.push(...positions.items);
    } catch (e) { console.warn('positions check failed:', e.message); }
    if (acc) try {
      const fills = await userFills(address);
      items.push(...lossLimitAlert({ trips: roundTrips(fills).closed, accountValue: acc.accountValue, now, config: config.positions, seen: state.seen || {}, url }));
    } catch (e) { console.warn('daily loss check failed:', e.message); }
  }
  const judged = new Map();
  const judgeOf = (r) => {
    if (!judged.has(r.coin)) judged.set(r.coin, perpPick(r, { paperByStrategy: ctx.paperByStrategy || {}, settings: config.perps, now: Date.now(), scanAt: perps?.at, regime, weights: ctx.weights }));
    return judged.get(r.coin);
  };
  items.push(...collectMessages({ perps, memes, config, state, url, now, judgeOf }));
  items.push(...collectOutcomes(state, url));
  if (perps && (fixtures || digestDue(state, now, config.digestHourUtc))) {
    items.push({ key: digestKey(now), text: digestMessage({ perps, state, now, url, extra: hooks.digest?.() || [] }) });
  }
  console.log(`${items.length} new message(s)`);

  const delivered = [];
  const keysOf = (it) => [it.key, ...(it.extraKeys || [])];
  if (dry) {
    for (const it of items) console.log(`---\n${it.text}`);
  } else if (!telegramToken() && !process.env.NTFY_TOPIC) {
    if (items.length) console.warn('No TELEGRAM_BOT_TOKEN or NTFY_TOPIC set: nothing sent.');
    for (const it of items) delivered.push(...keysOf(it));
  } else {
    for (const [k, it] of items.slice(0, MAX_PER_RUN).entries()) {
      if (k) await sleep(SEND_GAP_MS);
      if (await deliver(it.text, state)) delivered.push(...keysOf(it));
    }
  }
  if (dry) return { perps, memes, state, regime };
  markSeen(state, delivered, now);
  // Every valid signal is followed as a paper trade, sent or not, so the
  // server's track record does not depend on Telegram. Only the results of
  // signals that went out are reported.
  const sent = new Set(delivered);
  const valid = (perps?.results || []).filter((r) => r.signal?.status === 'valid' && r.plan
    && (QUALITY_RANK[r.quality] ?? 0) >= (QUALITY_RANK[config.minQuality] ?? 1));
  trackDelivered(state, valid, now, judgeOf);
  for (const t of state.tracked || []) {
    const key = `perp|${t.id}`;
    if (!t.sent) t.sent = sent.has(key) || Boolean(state.seen?.[key]);
  }
  settleOutcomes(state, delivered);
  // The positions snapshot moves on only once its messages went out, so an
  // opened or closed position is announced again if sending failed.
  if (positions && positions.items.every((it) => sent.has(it.key))) state.pos = positions.snapshot;
  if (!fixtures) saveState(stateFile, state);
  return { perps, memes, state, regime };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => { console.error(e); process.exit(1); });
}
