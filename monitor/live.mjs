#!/usr/bin/env node
// Always-on watcher for a small server (Railway, Render or any VPS). It runs
// the launch radar in real time and the same scan as monitor/scan.mjs every few
// minutes, and sends to Telegram and/or ntfy. It never trades and never needs a
// wallet. The radar needs Node 22 or newer (built-in WebSocket).
//
//   node monitor/live.mjs                         run until stopped
//   node monitor/live.mjs --dry-run               print messages instead of sending
//   node monitor/live.mjs --dry-run --fixtures    offline check on the test data, stops by itself
//
// Environment, all optional except where messages go:
//   TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, NTFY_TOPIC   where messages go (as for scan.mjs);
//                     without a token the log has a link that takes one (connect.mjs)
//   HL_ADDRESS        your Phantom EVM address, read only, for position alerts
//   APP_URL           the app's address, for links in messages
//   RADAR_KEYWORDS    words to alert on, separated by commas
//   RADAR_DEVS        developer wallets to follow, separated by commas
//   RADAR_WALLETS     smart wallets to follow (up to 10), separated by commas
//   RADAR_MIN_SCORE   alert threshold out of 100 (default 70)
//   SOLANA_RPC_URL    a private Solana RPC for faster on-chain checks
//   SCAN_EVERY_MIN    minutes between leverage and meme scans (default 5)
//   PORT              where the read-only API listens (Railway sets it; default 8080)
//   DATA_DIR          where learning and paper trades are kept (default: the
//                     Railway volume, else .monitor-state next to the code)
//   STATE_FILE        default <data>/state.json
//   TELEGRAM_COMMANDS off: alerts only, no buttons or commands
import { join, resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { main as scanOnce, deliver, appUrl, loadConfig, telegramPolling } from './scan.mjs';
import { createRadar } from '../docs/js/engines/radarLive.js';
import { isAddress, shortAddr } from '../docs/js/engines/radar.js';
import { setSocketFactory } from '../docs/js/data/pumpportal.js';
import { setFetch, relaxLimits } from '../docs/js/data/http.js';
import { dataDir, readJson, writeJson } from './store.mjs';
import { createHunter, hunterLine, HUNT } from './hunter.mjs';
import { createBundleBook } from './bundles.mjs';
import { createApi } from './api.mjs';
import { createCommandBot } from './telegram.mjs';
import { createConnect } from './connect.mjs';
import { telegramToken } from './telegramApi.mjs';
import { defang } from './botText.mjs';

const SEND_GAP_MS = 1100;
const TICK_MS = 60_000;
const NEWS_MS = 10 * 60_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The commit being run: Railway's variable when it builds from GitHub, else
// the HEAD of the clone the start command made.
export function versionOf(env = process.env, root = resolve(fileURLToPath(import.meta.url), '../..')) {
  if (env.RAILWAY_GIT_COMMIT_SHA) return env.RAILWAY_GIT_COMMIT_SHA;
  try {
    const head = readFileSync(join(root, '.git/HEAD'), 'utf8').trim();
    if (!head.startsWith('ref: ')) return head;
    const ref = head.slice(5);
    try { return readFileSync(join(root, '.git', ref), 'utf8').trim(); } catch { /* packed */ }
    const line = readFileSync(join(root, '.git/packed-refs'), 'utf8').split('\n').find((l) => l.endsWith(` ${ref}`));
    return line ? line.split(' ')[0] : '';
  } catch {
    return '';
  }
}

// One line on the radar's health for the server log: launches seen, promising
// ones, early reads, and how the on-chain checks went.
export function radarLine(status, launches, now) {
  const done = launches.filter((l) => l.forensics && !l.forensics.running);
  const n = (f) => done.filter((l) => f(l.forensics)).length;
  const hour = launches.filter((l) => l.seen === 'created' && now - l.createdAt < 3_600_000).length;
  const promising = launches.filter((l) => l.verdict === 'promising');
  const e = { tried: 0, ok: 0, busy: 0, missing: 0, failed: 0, ...status.early };
  const screened = launches.filter((l) => l.safety && !l.safety.running);
  const sc = (f) => screened.filter((l) => f(l.safety)).length;
  const level = (v) => sc((x) => !x.error && x.level === v);
  return `radar: ${status.state}, ${status.counts?.create ?? 0} created since start, ${hour} in the last hour, `
    + `${promising.length} promising (${promising.filter((l) => l.seen === 'migrated').length} first seen graduating), `
    + `early reads ok ${e.ok} of ${e.tried} (busy ${e.busy}, missing ${e.missing}, failed ${e.failed}); `
    + `checks ${done.length} (complete ${n((z) => !z.error && !z.tooMany && !z.partial)}, partial ${n((z) => !z.error && !z.tooMany && z.partial)}, too many ${n((z) => z.tooMany)}, failed ${n((z) => z.error)}); `
    + `safety screens ${screened.length} (passed ${level('passed')}, caution ${level('caution')}, incomplete ${level('incomplete')}, avoid ${level('avoid')}, failed ${sc((x) => x.error)})`;
}

export function radarSettings(env = process.env, config = {}) {
  const words = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean);
  const addrs = (v) => String(v || '').split(/[\s,]+/).map((x) => x.trim()).filter(isAddress);
  const m = config.memes || {};
  return {
    radarLive: true,
    radarAlerts: true,
    radarMinScore: Math.min(95, Math.max(40, Number(env.RADAR_MIN_SCORE) || 70)),
    radarKeywords: words(env.RADAR_KEYWORDS).slice(0, 50),
    trackedDevs: addrs(env.RADAR_DEVS).slice(0, 50),
    trackedWallets: addrs(env.RADAR_WALLETS).slice(0, 10),
    rpcUrl: env.SOLANA_RPC_URL || '',
    // A server can afford more RPC reads than a phone: page further back for a
    // launch first seen late, and read more of a launch's early trades.
    forensicsPages: 10,
    forensicsMaxTx: 40,
    accountUsd: m.accountUsd || 1000,
    memeAllocPct: m.memeAllocPct || 15,
    memePerTradePct: m.memePerTradePct || 10,
    launchSizePct: 50,
  };
}

// An alert as text. One about a coin says where to look at it; one about a
// story with no coin yet opens the trends page.
export function radarMessage(a, url) {
  return [
    defang(a.title),
    defang(a.body),
    a.mint ? (url ? `${url}#/launch/${a.mint}` : `https://dexscreener.com/solana/${a.mint}`) : (url ? `${url}#/${a.path || ''}` : ''),
    a.mint ? `العنوان: ${a.mint}` : '',
    'ليست نصيحة مالية.',
  ].filter(Boolean).join('\n');
}

// The buttons under it: a full check right in the chat, when the bot is there to
// answer, and the chart.
export function alertButtons(a, { polling = false } = {}) {
  if (!a.mint) return null;
  const row = [{ text: '📈 الشارت', url: `https://dexscreener.com/solana/${a.mint}` }];
  if (polling) row.unshift({ text: '🔎 فحص كامل', callback_data: `coin:${a.mint}` });
  return { inline_keyboard: [row] };
}

// One message at a time, about a second apart: Telegram's limit per chat.
export function sender({ dry, url, chatState, send = deliver, gapMs = SEND_GAP_MS }) {
  let chain = Promise.resolve();
  return {
    push(a) {
      const text = radarMessage(a, url);
      chain = chain.then(async () => {
        if (dry) { console.log(`--- radar\n${text}`); return; }
        if (!telegramToken() && !process.env.NTFY_TOPIC) { console.log(`radar (not sent): ${a.title}`); return; }
        try { await send(text, chatState, { markup: alertButtons(a, { polling: telegramPolling() }) }); } catch (e) { console.warn('radar send failed:', e.message); }
        await new Promise((r) => setTimeout(r, gapMs));
      });
      return chain;
    },
    flush: () => chain,
  };
}

async function run(argv) {
  const args = new Set(argv);
  const dry = args.has('--dry-run');
  const fixtures = args.has('--fixtures');
  const config = loadConfig();
  const url = appUrl();
  const everyMs = Math.max(1, Number(process.env.SCAN_EVERY_MIN) || 5) * 60_000;
  if (fixtures) {
    await import('../tests/mock-api.js');
    relaxLimits();
    setFetch(globalThis.createMockFetch());
    setSocketFactory((u) => new globalThis.MockWebSocket(u));
  }
  const settings = radarSettings(process.env, config);
  const send = sender({ dry, url, chatState: {} });
  // Learning, paper trades and trends live in the data folder; a dry run keeps nothing.
  const { dir, persistent } = dataDir();
  const store = dry || fixtures ? null : dir;
  const histFile = store ? join(store, 'radar-history.json') : null;
  let hunter = null;
  let radar = null;
  if (typeof globalThis.WebSocket === 'function' || fixtures) {
    radar = createRadar({
      getSettings: () => settings,
      onAlert: (a) => { send.push(a); },
      onLaunch: (l) => hunter?.onLaunch(l),
      onMigrate: (l) => hunter?.onMigrate(l),
      history: histFile ? { load: () => readJson(histFile, null), save: (h) => writeJson(histFile, h) } : null,
    });
  } else {
    console.warn('No WebSocket in this Node version (needs 22+): radar off, scans only.');
  }
  const bundles = createBundleBook({ file: store ? join(store, 'bundles.json') : null, rpcUrl: settings.rpcUrl });
  let bot = null;
  // What the app shows about the bot: never its name or who owns it.
  const telegram = () => (!telegramToken() ? 'none' : dry ? 'dry' : !bot ? 'alerts' : bot.state);
  hunter = createHunter({ radar, dir: store, persistent: Boolean(store) && persistent, send: (a) => send.push(a), settings, version: versionOf(), bundles, telegram });
  console.log(store ? `data: ${dir}${persistent ? '' : ' (temporary: attach a volume to keep learning across deploys)'}` : 'data: not kept (dry run)');

  // Trends first, so launches arriving at once can already match them.
  if (fixtures) await hunter.newsTick();
  if (radar) {
    radar.start();
    console.log(`radar on: ${settings.radarKeywords.length} keyword(s), ${settings.trackedDevs.length} developer(s), ${settings.trackedWallets.length} wallet(s), alerts from ${settings.radarMinScore}/100`);
  }

  const say = hunter.replies;
  // The bot runs from the token in the server's variables or, without one, from
  // the token given on the connect page. One that Telegram refuses opens the
  // page again.
  function startBot() {
    if (!telegramToken() || dry || process.env.TELEGRAM_COMMANDS === 'off') return;
    bot?.stop();
    bot = createCommandBot({ token: telegramToken(), dir: store, handlers: say, onRefused: () => connect?.open() });
    bot.start();
  }
  const connect = store ? createConnect({ dir: store, onToken: startBot }) : null;
  const api = createApi({ snapshot: () => hunter.snapshot(), health: () => hunter.health(), connect });
  const timers = [];

  const stop = () => {
    for (const id of timers) clearInterval(id);
    if (radar) radar.stop();
    if (bot) bot.stop();
    hunter.save();
    api.close();
    process.exit(0);
  };

  const scanArgs = [...(dry ? ['--dry-run'] : []), ...(fixtures ? ['--fixtures'] : [])];
  if (fixtures) {
    await sleep(1500);
    hunter.onScan(await scanOnce(scanArgs, hunter.scanHooks()));
    await hunter.tick();
    await hunter.priceTick();
    if (radar) {
      const st = radar.status();
      console.log(`radar: ${st.counts.create} launch(es), ${st.counts.migrate} migration(s), ${radar.alerts().length} alert(s)`);
      for (const l of radar.list('all').slice(0, 8)) console.log(`  ${String(l.score).padStart(3)} ${l.verdict.padEnd(9)} ${l.symbol || shortAddr(l.mint)}${l.trend ? ` (trend «${l.trend.term}» +${l.trend.boost})` : ''}`);
    }
    console.log(hunterLine(hunter.snapshot()));
    for (const cmd of ['top', 'early', 'trends', 'market', 'paper', 'learn', 'status']) console.log(`--- /${cmd}\n${say[cmd]()}`);
    const some = hunter.snapshot().memes[0];
    if (some) console.log(`--- a pasted address\n${await say.coin(some.mint)}`);
    await new Promise((r) => api.listen(0, '127.0.0.1', r));
    const res = await fetch(`http://127.0.0.1:${api.address().port}/api/v1/snapshot`, { headers: { 'Accept-Encoding': 'gzip' } });
    const snap = await res.json();
    console.log(`api: ${res.status}, snapshot with ${snap.picks.list.length} pick(s), ${snap.trends.hot.length} hot trend(s)`);
    api.close();
    if (radar) radar.stop();
    await send.flush();
    return;
  }

  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  const port = Number(process.env.PORT) || 8080;
  api.listen(port, () => console.log(`api on :${port} (GET /health, /api/v1/snapshot)`));
  startBot();
  if (!telegramToken()) console.warn('telegram: no token, so no bot and no alerts. Add TELEGRAM_BOT_TOKEN (from @BotFather) to this service\'s variables, deploy, then send the bot any message.');
  timers.push(setInterval(() => { hunter.tick().catch((e) => console.warn('hunter tick failed:', e.message)); }, TICK_MS));
  timers.push(setInterval(() => { hunter.priceTick().catch((e) => console.warn('price check failed:', e.message)); }, HUNT.priceEveryMs));
  timers.push(setInterval(() => { hunter.newsTick().catch((e) => console.warn('trends failed:', e.message)); }, NEWS_MS));
  setTimeout(() => { hunter.newsTick().catch((e) => console.warn('trends failed:', e.message)); }, 5000);
  for (;;) {
    try { hunter.onScan(await scanOnce(scanArgs, hunter.scanHooks())); } catch (e) { console.error('scan failed:', e.message); }
    if (radar) {
      radar.saveHistory();
      console.log(radarLine(radar.status(), radar.list('all'), Date.now()));
    }
    try { console.log(hunterLine(hunter.snapshot())); } catch (e) { console.warn('hunter line failed:', e.message); }
    await sleep(everyMs);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run(process.argv.slice(2)).catch((e) => { console.error(e); process.exit(1); });
}
