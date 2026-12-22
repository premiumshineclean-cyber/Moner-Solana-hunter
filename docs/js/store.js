// Everything the app remembers lives on this phone only (localStorage).
// No accounts, no servers, no private keys.

const KEY = 'moner:v1';

export const DEFAULT_SETTINGS = {
  accountUsd: 1000,
  riskPct: 1,
  levCap: 20,
  perpTf: '1h',
  perpTop: 20,
  perpBars: 5000,
  maxOpenRiskPct: 3,
  memeAllocPct: 15,
  memePerTradePct: 10,
  minLiquidity: 10000,
  minMcap: 20000,
  maxMcap: 50000000,
  minVolH1: 3000,
  minAgeMin: 10,
  maxAgeDays: 30,
  screenTop: 10,
  useTrench: true,
  autoRefreshMin: 5,
  monitorOn: false,
  notify: false,
  sound: true,
  vibrate: true,
  keepAwake: false,
  jupiterKey: '',
  rpcUrl: '',
  serverUrl: 'https://watcher-production-9f7ac45a.up.railway.app',
  solAddress: '',
  evmAddress: '',
  liqAlertPct: 2,
  paperAuto: true,
  dailyLossPct: 3,
  // { [strategyId]: 'on' | 'off' }: the user's choice over the paper-results pause.
  strategyOverride: {},
  // Launch radar (pump.fun stream). Lists hold short strings the user typed.
  radarLive: true,
  radarAlerts: true,
  radarMinScore: 70,
  radarKeywords: [],
  trackedDevs: [],
  trackedWallets: [],
  launchSizePct: 50,
  // 'auto' follows the phone; read by js/theme.js before the first paint.
  theme: 'auto',
  settingsVersion: 2,
};

export const SETTINGS_VERSION = 2;
const LIST_SETTINGS = ['radarKeywords', 'trackedDevs', 'trackedWallets'];
const THEMES = ['auto', 'light', 'dark'];

// Saved settings on top of the defaults, with the shapes checked. Objects and
// lists are copied so a change never writes into DEFAULT_SETTINGS.
export function migrateSettings(saved, fromVersion = saved?.settingsVersion) {
  const s = { ...DEFAULT_SETTINGS, ...(saved && typeof saved === 'object' ? saved : {}) };
  const v = Number(fromVersion) || 1;
  // Version 2 tests strategies on 5000 bars (about 7 months on 1h) instead of
  // 1000: the old default moves up with it. Nothing in the app set another value.
  if (v < 2 && Number(s.perpBars) === 1000) s.perpBars = 5000;
  const ov = s.strategyOverride;
  s.strategyOverride = ov && typeof ov === 'object' && !Array.isArray(ov)
    ? Object.fromEntries(Object.entries(ov).filter(([, x]) => x === 'on' || x === 'off'))
    : {};
  for (const k of LIST_SETTINGS) s[k] = Array.isArray(s[k]) ? s[k].filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()).slice(0, 50) : [];
  if (!THEMES.includes(s.theme)) s.theme = 'auto';
  s.settingsVersion = SETTINGS_VERSION;
  return s;
}

// A paper trade read back from storage or a backup must have the fields the
// paper engine works with, or it is dropped.
function isPaper(t) {
  return Boolean(t && typeof t === 'object' && typeof t.id === 'string' && typeof t.coin === 'string' && (t.side === 'long' || t.side === 'short')
    && [t.entry, t.stop, t.curStop, t.target, t.cursor].every(Number.isFinite) && Array.isArray(t.targets) && t.targets.every(Number.isFinite));
}

function load() {
  try {
    const d = JSON.parse(localStorage.getItem(KEY) || '{}');
    return {
      settings: migrateSettings(d.settings),
      watch: Array.isArray(d.watch) ? d.watch : [],
      journal: Array.isArray(d.journal) ? d.journal : [],
      manual: d.manual && typeof d.manual === 'object' ? d.manual : {},
      seenSignals: d.seenSignals && typeof d.seenSignals === 'object' ? d.seenSignals : {},
      posFired: d.posFired && typeof d.posFired === 'object' ? d.posFired : {},
      paper: Array.isArray(d.paper) ? d.paper.filter(isPaper) : [],
    };
  } catch {
    return { settings: migrateSettings(null), watch: [], journal: [], manual: {}, seenSignals: {}, posFired: {}, paper: [] };
  }
}

export const db = load();

export function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(db));
    return true;
  } catch {
    return false;
  }
}

export function setSettings(patch) {
  Object.assign(db.settings, patch);
  save();
}

const uid = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

// A watched plan: the monitor compares live prices with its levels.
export function addWatch(item) {
  const existing = db.watch.find((w) => w.kind === item.kind && w.key === item.key);
  if (existing) Object.assign(existing, item, { fired: {} });
  else db.watch.unshift({ id: uid(), createdAt: Date.now(), fired: {}, ...item });
  save();
}

export function removeWatch(id) {
  db.watch = db.watch.filter((w) => w.id !== id);
  save();
}

export function addJournal(entry) {
  db.journal.unshift({ id: uid(), openedAt: Date.now(), status: 'open', ...entry });
  save();
}

export function closeJournal(id, exit) {
  const j = db.journal.find((x) => x.id === id);
  if (!j || !Number.isFinite(exit)) return;
  const dir = j.side === 'long' ? 1 : -1;
  const risk = Math.abs(j.entry - j.stop);
  j.exit = exit;
  j.closedAt = Date.now();
  j.status = 'closed';
  j.R = risk > 0 ? ((exit - j.entry) * dir) / risk : null;
  j.pnlUsd = Number.isFinite(j.qty) ? (exit - j.entry) * dir * j.qty : null;
  save();
}

export function removeJournal(id) {
  db.journal = db.journal.filter((x) => x.id !== id);
  save();
}

export function setManual(mint, values) {
  db.manual[mint] = values;
  save();
}

// Keys a backup file must never carry: a shared backup would hand them out.
const PRIVATE_SETTINGS = ['jupiterKey', 'rpcUrl'];

export function exportData() {
  const settings = { ...db.settings };
  for (const k of PRIVATE_SETTINGS) delete settings[k];
  return JSON.stringify({ ...db, settings, exportedAt: new Date().toISOString() }, null, 2);
}

export function importData(text) {
  const d = JSON.parse(text);
  if (!d || typeof d !== 'object' || !d.settings || typeof d.settings !== 'object') throw new Error('الملف غير صالح');
  const settings = { ...DEFAULT_SETTINGS };
  for (const [k, val] of Object.entries(d.settings)) {
    if (Object.hasOwn(DEFAULT_SETTINGS, k) && typeof val === typeof DEFAULT_SETTINGS[k]) settings[k] = val;
  }
  for (const k of PRIVATE_SETTINGS) if (!d.settings[k]) settings[k] = db.settings[k];
  db.settings = migrateSettings(settings, d.settings.settingsVersion);
  db.watch = Array.isArray(d.watch) ? d.watch : [];
  db.journal = Array.isArray(d.journal) ? d.journal : [];
  db.manual = d.manual && typeof d.manual === 'object' ? d.manual : {};
  db.paper = Array.isArray(d.paper) ? d.paper.filter(isPaper) : [];
  save();
}

export function wipe() {
  localStorage.removeItem(KEY);
  Object.assign(db, load());
}
