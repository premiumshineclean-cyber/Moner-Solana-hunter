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
//   TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, NTFY_TOPIC   where messages go (as for scan.mjs)
//   HL_ADDRESS        your Phantom EVM address, read only, for position alerts
//   APP_URL           the app's address, for links in messages
//   RADAR_KEYWORDS    words to alert on, separated by commas
//   RADAR_DEVS        developer wallets to follow, separated by commas
//   RADAR_WALLETS     smart wallets to follow (up to 10), separated by commas
//   RADAR_MIN_SCORE   alert threshold out of 100 (default 70)
//   SOLANA_RPC_URL    a private Solana RPC for faster on-chain checks
//   SCAN_EVERY_MIN    minutes between leverage and meme scans (default 5)
//   STATE_FILE        default .monitor-state/state.json
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { main as scanOnce, deliver, appUrl, loadConfig } from './scan.mjs';
import { createRadar } from '../docs/js/engines/radarLive.js';
import { isAddress, shortAddr } from '../docs/js/engines/radar.js';
import { setSocketFactory } from '../docs/js/data/pumpportal.js';
import { setFetch, relaxLimits } from '../docs/js/data/http.js';

const SEND_GAP_MS = 1100;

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

// A token's name or description can hold a domain, and Telegram turns a bare
// domain into a link. Breaking its dot keeps only the app's own links clickable.
const defang = (s) => String(s || '').replace(/([a-z0-9-])\.([a-z]{2,})/gi, '$1․$2');

export function radarMessage(a, url) {
  return [
    defang(a.title),
    defang(a.body),
    url ? `${url}#/launch/${a.mint}` : `https://dexscreener.com/solana/${a.mint}`,
    `العنوان: ${a.mint}`,
    'ليست نصيحة مالية.',
  ].filter(Boolean).join('\n');
}

// One message at a time, about a second apart: Telegram's limit per chat.
export function sender({ dry, url, chatState, send = deliver, gapMs = SEND_GAP_MS }) {
  let chain = Promise.resolve();
  return {
    push(a) {
      const text = radarMessage(a, url);
      chain = chain.then(async () => {
        if (dry) { console.log(`--- radar\n${text}`); return; }
        if (!process.env.TELEGRAM_BOT_TOKEN && !process.env.NTFY_TOPIC) { console.log(`radar (not sent): ${a.title}`); return; }
        try { await send(text, chatState); } catch (e) { console.warn('radar send failed:', e.message); }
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
  let radar = null;
  if (typeof globalThis.WebSocket === 'function' || fixtures) {
    radar = createRadar({
      getSettings: () => settings,
      onAlert: (a) => { send.push(a); },
      history: null,
    });
    radar.start();
    console.log(`radar on: ${settings.radarKeywords.length} keyword(s), ${settings.trackedDevs.length} developer(s), ${settings.trackedWallets.length} wallet(s), alerts from ${settings.radarMinScore}/100`);
  } else {
    console.warn('No WebSocket in this Node version (needs 22+): radar off, scans only.');
  }

  const stop = () => {
    if (radar) radar.stop();
    process.exit(0);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);

  const scanArgs = [...(dry ? ['--dry-run'] : []), ...(fixtures ? ['--fixtures'] : [])];
  if (fixtures) {
    await new Promise((r) => setTimeout(r, 1500));
    await scanOnce(scanArgs);
    if (radar) {
      const st = radar.status();
      console.log(`radar: ${st.counts.create} launch(es), ${st.counts.migrate} migration(s), ${radar.alerts().length} alert(s)`);
      for (const l of radar.list('all').slice(0, 8)) console.log(`  ${String(l.score).padStart(3)} ${l.verdict.padEnd(9)} ${l.symbol || shortAddr(l.mint)}`);
      radar.stop();
    }
    await send.flush();
    return;
  }
  for (;;) {
    try { await scanOnce(scanArgs); } catch (e) { console.error('scan failed:', e.message); }
    if (radar) console.log(radarLine(radar.status(), radar.list('all'), Date.now()));
    await new Promise((r) => setTimeout(r, everyMs));
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run(process.argv.slice(2)).catch((e) => { console.error(e); process.exit(1); });
}
