// In-memory app state plus the last scan results cached on the phone, so the
// app opens with yesterday's view instantly and refreshes in the background.
import { db } from './store.js';
import { scanPerps } from './engines/perps.js';
import { scanMemes, chartRows, judgeRows, sortRows, MEME_DEFAULTS } from './engines/memes.js';
import { marketRegime } from './engines/regime.js';
import { fearGreed, globalMarket } from './data/solana.js';
import { account } from './data/hyperliquid.js';
import { server, serverContext, loadServer } from './data/server.js';
import { autoTrack, advancePaper, paperList } from './paperbook.js';
import { strategyBoard, pausedIds } from './engines/scoreboard.js';

const CACHE = 'moner:cache:v1';

export const state = {
  perps: null,
  perpsBusy: false,
  perpsError: null,
  memes: null,
  memesBusy: false,
  memesError: null,
  fng: null,
  global: null,
  positions: null,
  positionsError: null,
  progress: '',
  lastRefresh: 0,
};

const subs = new Set();
export const subscribe = (fn) => { subs.add(fn); return () => subs.delete(fn); };
export function set(patch) {
  Object.assign(state, patch);
  for (const fn of subs) fn(patch);
}

try {
  const c = JSON.parse(localStorage.getItem(CACHE) || 'null');
  if (c) Object.assign(state, { perps: c.perps || null, memes: c.memes || null, fng: c.fng || null, global: c.global || null });
} catch { /* first run */ }

function persist() {
  try {
    const memes = state.memes && { ...state.memes, others: (state.memes.others || []).slice(0, 30).map(slimRow), rows: state.memes.rows.map(slimRow) };
    localStorage.setItem(CACHE, JSON.stringify({ perps: state.perps, memes, fng: state.fng, global: state.global }));
  } catch { /* storage full: keep in memory only */ }
}

function slimRow(r) {
  const { pair, candles, ...rest } = r;
  return { ...rest, pair: pair ? { dexId: pair.dexId, url: pair.url, pairAddress: pair.pairAddress, priceChange: pair.priceChange, volume: pair.volume, marketCap: pair.marketCap, fdv: pair.fdv } : null };
}

export function perpSettings() {
  const s = db.settings;
  return { tf: s.perpTf, top: s.perpTop, bars: s.perpBars, accountUsd: s.accountUsd, riskPct: s.riskPct, levCap: s.levCap, maxOpenRiskPct: s.maxOpenRiskPct };
}

// Each strategy's backtest on all markets next to its paper results, and
// whether its signals are shown (paper losses pause it, the user can override).
export function strategyStatus() {
  return strategyBoard({ paper: paperList(), pooled: state.perps?.pooled || null, overrides: db.settings.strategyOverride });
}

export const currentPaused = () => [...pausedIds(strategyStatus())];

export function memeSettings() {
  const s = db.settings;
  const out = { ...MEME_DEFAULTS };
  for (const k of Object.keys(MEME_DEFAULTS)) if (Number.isFinite(Number(s[k]))) out[k] = Number(s[k]);
  return { ...out, accountUsd: s.accountUsd, memeAllocPct: s.memeAllocPct, memePerTradePct: s.memePerTradePct, jupiterKey: s.jupiterKey || '', rpcUrl: s.rpcUrl || '', useTrench: s.useTrench };
}

// The market around every trade, from the newer of two readings: this phone's
// own scan and the server's. Older than that, the market is unknown.
const MARKET_MS = 45 * 60_000;
export function market(now = Date.now(), theirs = serverContext(server.snap, now).regime) {
  const at = state.perps?.at || 0;
  const own = now - at <= MARKET_MS ? marketRegime({ perps: state.perps.results, fng: state.fng, global: state.global, now, at }) : null;
  return own && theirs ? (theirs.at > own.at ? theirs : own) : own || theirs;
}

// What every judgement made on this phone takes, the same things the server's
// own takes (monitor/hunter.mjs).
export function scoring(now = Date.now()) {
  const c = serverContext(server.snap, now);
  return { now, regime: market(now, c.regime), hot: c.hot, weights: c.weights };
}

export async function runPerps() {
  if (state.perpsBusy) return;
  set({ perpsBusy: true, perpsError: null });
  try {
    const watch = db.watch.filter((w) => w.kind === 'perp').map((w) => w.coin);
    const r = await scanPerps({ settings: { ...perpSettings(), paused: currentPaused() }, watch, onProgress: (progress) => set({ progress }) });
    set({ perps: r, perpsBusy: false, progress: '' });
    persist();
    autoTrack(r);
    advancePaper().then((changed) => changed && set({ paperAt: Date.now() })).catch(() => {});
  } catch (e) {
    set({ perpsBusy: false, perpsError: e.message || 'تعذّر الفحص', progress: '' });
  }
}

// The coins come up as soon as they are screened and judged; the charts of the
// best ones follow one by one, and with them where to enter, so the order can
// still change until the scan says it is done.
const CHARTS = 8;
export async function runMemes() {
  if (state.memesBusy) return;
  set({ memesBusy: true, memesError: null });
  try {
    const settings = memeSettings();
    const asked = Promise.race([loadServer({ maxAgeMs: 5 * 60_000 }), new Promise((r) => setTimeout(r, 5000))]);
    const r = await scanMemes({
      settings,
      manual: db.manual,
      onProgress: (progress) => set({ progress }),
      enrich: async () => { await asked; return serverContext().bundles; },
    });
    const judge = () => { judgeRows(r.rows, scoring()); sortRows(r.rows); };
    judge();
    set({ memes: r });
    const charted = await chartRows(r.rows, settings, { limit: CHARTS, onChart: (row, n, of) => set({ progress: `قراءة شارتات أفضل العملات ${n}/${of}: ${row.symbol}` }) });
    judge();
    set({ memes: { ...r, charted }, memesBusy: false, progress: '' });
    persist();
  } catch (e) {
    set({ memesBusy: false, memesError: e.message || 'تعذّر الفحص', progress: '' });
  }
}

export async function loadFng() {
  try { set({ fng: await fearGreed() }); } catch { /* optional */ }
}

// The whole market (CoinGecko), shown as context on the home screen only.
export async function loadGlobal() {
  try { set({ global: await globalMarket() }); } catch { /* optional */ }
}

export async function loadPositions() {
  const addr = db.settings.evmAddress;
  if (!/^0x[0-9a-fA-F]{40}$/.test(addr || '')) { set({ positions: null }); return; }
  try {
    set({ positions: await account(addr), positionsError: null });
  } catch (e) {
    set({ positionsError: e.message });
  }
}

export async function refreshAll() {
  set({ lastRefresh: Date.now() });
  loadFng();
  loadGlobal();
  loadPositions();
  loadServer({ maxAgeMs: 2 * 60_000 });
  await runPerps();
  await runMemes();
}
