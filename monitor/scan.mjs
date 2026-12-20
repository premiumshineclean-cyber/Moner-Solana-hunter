#!/usr/bin/env node
// Round-the-clock monitor for GitHub Actions (.github/workflows/monitor.yml).
// Runs the same engines as the app, then sends NEW signals to Telegram and/or
// ntfy. It never trades and never needs a wallet.
//
//   node monitor/scan.mjs                         scan and send
//   node monitor/scan.mjs --dry-run               print messages instead of sending
//   node monitor/scan.mjs --dry-run --fixtures    offline run on test data
//
// Secrets come from the environment only: TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID
// (optional: otherwise the first private chat that messages the bot is kept),
// NTFY_TOPIC (optional). APP_URL overrides the app link in messages.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanPerps } from '../docs/js/engines/perps.js';
import { scanMemes } from '../docs/js/engines/memes.js';
import { setFetch, relaxLimits } from '../docs/js/data/http.js';
import { strategyById, tfLabel } from '../docs/js/ta/strategies.js';
import * as f from '../docs/js/ui/format.js';

const here = dirname(fileURLToPath(import.meta.url));
const QUALITY_RANK = { weak: 0, medium: 1, strong: 2 };
const SEEN_DAYS = 4;
const MAX_PER_RUN = 8;

export function loadConfig() {
  return JSON.parse(readFileSync(resolve(here, 'config.json'), 'utf8'));
}

function loadState(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return { seen: {} }; }
}

function saveState(file, state) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(state));
}

export function appUrl(env = process.env) {
  if (env.APP_URL) return env.APP_URL.replace(/\/?$/, '/');
  const [owner, name] = (env.GITHUB_REPOSITORY || '').split('/');
  return owner && name ? `https://${owner.toLowerCase()}.github.io/${name}/` : '';
}

export function perpMessage(r, url) {
  const s = r.signal;
  const p = r.plan;
  const e = r.evals[s.strategy];
  const sign = p.side === 'long' ? -1 : 1;
  return [
    `${p.side === 'long' ? '🟢' : '🔴'} إشارة جديدة: ${r.coin} ${f.SIDE_AR[p.side]}`,
    `${strategyById(s.strategy)?.name} — فريم ${tfLabel(r.tf)} — جودة ${f.QUALITY_AR[r.quality]}`,
    `الدخول ${f.price(p.limitEntry ?? p.entry)} | الوقف ${f.price(p.stop)} (${f.pct(p.stopPct * sign, 2)})`,
    `الأهداف ${p.targets.map(f.price).join(' / ')}`,
    `رافعة آمنة حتى ${p.safeLeverage}× | التصفية على ${Math.round(p.leverage)}×: ${f.price(p.liq)}`,
    `الاختبار: ${f.count(e.all.n, f.TRADES)}، ${Math.round(e.all.winRate)}% ربح، ${f.r(e.all.expectancyR)} للصفقة بعد الرسوم`,
    url ? `${url}#/perp/${encodeURIComponent(r.coin)}` : '',
    'ليست نصيحة مالية.',
  ].filter(Boolean).join('\n');
}

export function memeMessage(r, url) {
  const p = r.plan;
  return [
    `🎯 ميم في منطقة دخول: ${r.symbol}`,
    `الفحص: ${r.screen.ar.verdict}`,
    `القيمة السوقية ${f.usd(r.mcap)} | ساعة ${f.pct(r.chg.h1, 0)}`,
    p.zone ? `منطقة الدخول ${f.price(p.zone.lo)} - ${f.price(p.zone.hi)} | الوقف ${f.price(p.stop)}` : `الوقف ${f.price(p.stop)}`,
    'عند 2x اسحب رأس مالك.',
    `https://dexscreener.com/solana/${r.pairAddress}`,
    url ? `${url}#/meme/${encodeURIComponent(r.mint)}` : '',
    'ليست نصيحة مالية.',
  ].filter(Boolean).join('\n');
}

// New perp signals and meme entries not sent before. Read-only: the caller marks
// what was actually delivered, so a failed send is retried on the next run.
export function collectMessages({ perps, memes, config, state, url, now = Date.now() }) {
  const seen = state.seen || {};
  const out = [];
  for (const r of perps?.results || []) {
    const s = r.signal;
    if (!s || s.status !== 'valid' || !r.plan) continue;
    if ((QUALITY_RANK[r.quality] ?? 0) < (QUALITY_RANK[config.minQuality] ?? 1)) continue;
    const key = `perp|${r.coin}|${s.strategy}|${s.time}`;
    if (!seen[key]) out.push({ key, text: perpMessage(r, url) });
  }
  for (const r of memes?.rows || []) {
    if (!config.memeLevels.includes(r.screen?.level) || r.plan?.stage !== 'zone') continue;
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

// The chat that may receive alerts: TELEGRAM_CHAT_ID when set, otherwise the
// first private chat that messaged the bot, remembered in the state so a
// stranger who finds the bot later cannot take the alerts over.
async function telegramChatId(token, state) {
  if (process.env.TELEGRAM_CHAT_ID) return process.env.TELEGRAM_CHAT_ID;
  if (state.telegramChatId) return state.telegramChatId;
  const res = await fetch(`https://api.telegram.org/bot${token}/getUpdates`).then((x) => x.json()).catch(() => ({}));
  const chat = (res.result || []).map((u) => (u.message || u.edited_message)?.chat).find((c) => c?.type === 'private');
  if (!chat) return null;
  state.telegramChatId = String(chat.id);
  return state.telegramChatId;
}

async function deliver(text, state) {
  let ok = false;
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (token) {
    const chat = await telegramChatId(token, state);
    if (!chat) console.warn('Telegram: no chat yet. Open your bot in Telegram and send it any message.');
    else {
      const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }),
      }).catch(() => null);
      if (res?.ok) ok = true; else console.warn('Telegram send failed', res?.status);
    }
  }
  if (process.env.NTFY_TOPIC) {
    const res = await fetch(`https://ntfy.sh/${encodeURIComponent(process.env.NTFY_TOPIC)}`, { method: 'POST', body: text }).catch(() => null);
    if (res?.ok) ok = true; else console.warn('ntfy send failed', res?.status);
  }
  return ok;
}

async function main(argv) {
  const args = new Set(argv);
  const dry = args.has('--dry-run');
  const fixtures = args.has('--fixtures');
  const stateFile = resolve(process.env.STATE_FILE || resolve(here, '../.monitor-state/state.json'));
  const config = loadConfig();
  if (fixtures) {
    await import('../tests/mock-api.js');
    relaxLimits();
    setFetch(globalThis.createMockFetch());
  }
  const state = fixtures ? { seen: {} } : loadState(stateFile);
  let perps = null;
  let memes = null;
  try {
    perps = await scanPerps({ settings: config.perps, onProgress: (m) => console.log(m) });
  } catch (e) { console.warn('perps scan failed:', e.message); }
  if (config.memes.enabled) {
    try {
      memes = await scanMemes({ settings: config.memes, onProgress: (m) => console.log(m) });
    } catch (e) { console.warn('meme scan failed:', e.message); }
  }
  const items = collectMessages({ perps, memes, config, state, url: appUrl() });
  console.log(`${items.length} new message(s)`);
  const delivered = [];
  if (dry) {
    for (const it of items) console.log(`---\n${it.text}`);
  } else if (!process.env.TELEGRAM_BOT_TOKEN && !process.env.NTFY_TOPIC) {
    console.warn('No TELEGRAM_BOT_TOKEN or NTFY_TOPIC set: nothing sent.');
    delivered.push(...items.map((it) => it.key));
  } else {
    for (const it of items.slice(0, MAX_PER_RUN)) if (await deliver(it.text, state)) delivered.push(it.key);
  }
  markSeen(state, delivered);
  if (!fixtures) saveState(stateFile, state);
  if (!perps && !memes) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => { console.error(e); process.exit(1); });
}
