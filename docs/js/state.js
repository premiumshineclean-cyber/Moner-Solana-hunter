// In-memory app state plus the last scan results cached on the phone, so the
// app opens with yesterday's view instantly and refreshes in the background.
import { db } from './store.js';
import { scanPerps } from './engines/perps.js';
import { scanMemes, MEME_DEFAULTS } from './engines/memes.js';
import { fearGreed, globalMarket } from './data/solana.js';
import { account } from './data/hyperliquid.js';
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
  return { ...out, accountUsd: s.accountUsd, memeAllocPct: s.memeAllocPct, memePerTradePct: s.memePerTradePct, jupiterKey: s.jupiterKey || '', useTrench: s.useTrench };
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

export async function runMemes() {
  if (state.memesBusy) return;
  set({ memesBusy: true, memesError: null });
  try {
    const r = await scanMemes({ settings: memeSettings(), manual: db.manual, onProgress: (progress) => set({ progress }) });
    set({ memes: r, memesBusy: false, progress: '' });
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
  await runPerps();
  await runMemes();
}
