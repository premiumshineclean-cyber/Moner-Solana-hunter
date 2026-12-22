// Every trade this phone found, ranked on one scale, next to the server's own
// ranking. Shared by the hunt, the dashboard and the detail screens, so none of
// them can tell a different story about the same trade.
import { state, scoring } from './state.js';
import { db } from './store.js';
import { radar } from './radarRuntime.js';
import { server, serverContext } from './data/server.js';
import { judgeRows, sortRows } from './engines/memes.js';
import { buildPicks, comparePicks, launchPick, perpPick } from './engines/picks.js';

export const KIND_AR = { perp: 'صفقة رافعة', launch: 'إطلاق جديد', meme: 'ميم كوين' };

const paperByStrategy = () => Object.fromEntries((server.snap?.paper?.perps?.board || []).map((b) => [b.id, { n: b.n, expectancyR: b.expectancyR }]));

// How trades judged like this one did on the server.
export function oddsFor(p, ctx = serverContext()) {
  return p.kind === 'perp' ? null : p.odds || ctx.oddsFor(p.kind, p.score);
}

// The phone's own trades, judged again now: data that got old since the scan
// lowers its confidence, and a market that turned moves its points.
export function phonePicks(now = Date.now()) {
  const perps = state.perps?.results || [];
  const memes = state.memes?.rows || [];
  const launches = db.settings.radarLive ? radar.list('all') : [];
  if (!perps.length && !memes.length) return null;
  const ctx = scoring(now);
  judgeRows(memes, ctx);
  sortRows(memes);
  const r = buildPicks({ perps, memes, launches, now, paperByStrategy: paperByStrategy(), settings: db.settings, regime: ctx.regime, weights: ctx.weights, perpsAt: state.perps?.at || null });
  const theirs = serverContext(server.snap, now);
  for (const p of r.picks) p.odds = oddsFor(p, theirs);
  return { source: 'phone', at: Math.max(state.perps?.at || 0, state.memes?.at || 0), list: r.picks, compare: r.picks.length > 1 ? comparePicks(r.picks[0], r.picks[1]) : [] };
}

// One launch as a pick, or null while the radar has too little on it.
export function launchAsPick(l, now = Date.now()) {
  const ctx = scoring(now);
  const p = launchPick(l, now, { regime: ctx.regime, weights: ctx.weights });
  if (p) p.odds = oddsFor(p);
  return p;
}

// The score of every open signal, by market.
export const perpScores = () => new Map((phonePicks()?.list || []).filter((p) => p.kind === 'perp').map((p) => [p.title, p]));

// One market's open signal as a pick: the scan's own when it is about the same
// signal, so the page and the hunt show one score, or judged now from the page's
// newer reading. Null when there is no valid signal.
export function perpAsPick(d, now = Date.now()) {
  const same = (p) => p.id === `perp:${d.coin}` && p.side === d.signal?.side && p.strategy === d.signal?.strategy;
  const scanned = phonePicks(now)?.list.find(same);
  if (scanned) return scanned;
  const ctx = scoring(now);
  return perpPick({ ...d, crowd: d.context?.crowd || d.crowd || null }, { paperByStrategy: paperByStrategy(), settings: db.settings, now, scanAt: now, regime: ctx.regime, weights: ctx.weights });
}

// The snapshot comes from outside the app: only well-formed picks, in-app links
// and numeric scores get through.
const hashHref = (h) => (typeof h === 'string' && /^#\/[\w\-./%]*$/.test(h) ? h : '#/');
const okPick = (p) => p && KIND_AR[p.kind] && Array.isArray(p.parts) && Number.isFinite(Number(p.score));

export function serverPicksOf(snap) {
  const p = snap?.picks;
  if (!Array.isArray(p?.list)) return null;
  const list = p.list.filter(okPick).map((x) => ({ ...x, score: Math.round(Number(x.score)), href: hashHref(x.href) }));
  return { source: 'server', at: Number(snap.scans?.at || p.at) || 0, list, compare: Array.isArray(p.compare) ? p.compare.filter((c) => typeof c === 'string') : [] };
}

// The newer scan wins; the phone's own scan, just made, usually is.
export function choosePicks(local, remote) {
  if (!local) return remote;
  if (!remote) return local;
  return remote.at > local.at ? remote : local;
}

export const bestPicks = (now = Date.now()) => choosePicks(phonePicks(now), serverPicksOf(server.snap));
