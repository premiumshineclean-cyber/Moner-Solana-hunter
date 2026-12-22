// Paper trades kept on this phone: created from signals (automatically when
// `paperAuto` is on) and advanced on Hyperliquid 5-minute candles.
import { db, save } from './store.js';
import { candles } from './data/hyperliquid.js';
import { paperFromPlan, advanceTrades, PAPER, ACTIVE } from './engines/paper.js';
import { PHANTOM_FEE_PCT } from './engines/perps.js';

export const paperList = () => {
  if (!Array.isArray(db.paper)) db.paper = [];
  return db.paper;
};

function trim() {
  const list = paperList();
  if (list.length <= PAPER.keep) return;
  const done = list.filter((t) => !ACTIVE.has(t.status)).sort((a, b) => (a.exitAt || a.createdAt) - (b.exitAt || b.createdAt));
  const drop = new Set(done.slice(0, list.length - PAPER.keep).map((t) => t.id));
  db.paper = list.filter((t) => !drop.has(t.id));
}

export function trackPaper(res, { auto = false, now = Date.now() } = {}) {
  const t = paperFromPlan(res, { auto, now, feePct: PHANTOM_FEE_PCT });
  if (!t) return null;
  const list = paperList();
  if (list.some((x) => x.id === t.id)) return null;
  list.unshift(t);
  trim();
  save();
  return t;
}

export function isTracked(res) {
  const s = res?.signal;
  return Boolean(s && paperList().some((t) => t.id === `${res.coin}|${s.strategy}|${s.time}`));
}

// Every valid medium or strong signal of a scan becomes a paper trade.
export function autoTrack(scan) {
  if (!db.settings.paperAuto || !scan?.results) return 0;
  let n = 0;
  for (const r of scan.results) {
    if (r.signal?.status !== 'valid' || !r.plan || (r.quality !== 'strong' && r.quality !== 'medium')) continue;
    if (trackPaper(r, { auto: true })) n += 1;
  }
  return n;
}

let busy = false;
export async function advancePaper(now = Date.now()) {
  if (busy) return false;
  busy = true;
  try {
    const changed = await advanceTrades(paperList(), { now, fetchCandles: candles });
    if (changed) save();
    return changed > 0;
  } finally {
    busy = false;
  }
}

export function clearPaper() {
  db.paper = [];
  save();
}
