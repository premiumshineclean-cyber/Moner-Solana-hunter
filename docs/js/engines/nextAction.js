// The one decision the home screen puts first, in order of urgency: an open
// position near liquidation, then the strongest backtested leverage signal
// (one per correlated cluster), then a launch that is still early, unflagged
// and passed every safety item, then a meme that passed the safety screen.
// When none qualifies the answer is to wait, with what was checked.
import { checklist } from './radar.js';

const QUALITY_RANK = { strong: 2, medium: 1 };
const EARLY = new Set(['fresh', 'early', 'running']);
// A launch is a "now" decision only in its first half hour; after that the
// radar screen still lists it, but it no longer leads the home screen.
export const LAUNCH_FRESH_MS = 30 * 60_000;
// A meme in its entry zone is a better "now" than one that is still flying;
// a broken chart is no decision at all.
const MEME_STAGE_RANK = { zone: 3, zoneQuiet: 2, wait: 1, deep: 1 };
const MEME_SKIP = new Set(['broken', 'avoid']);

export function launchReady(l, now) {
  if (!l || l.verdict !== 'promising' || l.migrated || !EARLY.has(l.stage)) return false;
  if (!(now - l.createdAt < LAUNCH_FRESH_MS)) return false;
  if ((l.flags || []).some((x) => x.level === 'warn' || x.level === 'danger')) return false;
  // Unknown is not a pass: every item must be known and passed.
  return checklist(l).every((c) => c.ok === true);
}

export function nextAction({ positions = [], liqAlertPct = 5, perps = [], launches = [], memes = [], now = Date.now() } = {}) {
  const near = positions
    .filter((p) => Number.isFinite(p?.liqDistPct) && p.liqDistPct < liqAlertPct)
    .sort((a, b) => a.liqDistPct - b.liqDistPct)[0];
  if (near) return { kind: 'position', tone: 'danger', coin: near.coin, side: near.side, liqDistPct: near.liqDistPct, href: '#/positions' };

  const perp = perps
    .filter((r) => r?.signal?.status === 'valid' && r.plan && QUALITY_RANK[r.quality] && (!r.cluster?.pick || r.cluster.pick === r.coin))
    .sort((a, b) => QUALITY_RANK[b.quality] - QUALITY_RANK[a.quality])[0];
  if (perp) {
    return { kind: 'perp', tone: 'go', coin: perp.coin, side: perp.signal.side, quality: perp.quality, res: perp, href: `#/perp/${encodeURIComponent(perp.coin)}` };
  }

  const launch = launches.filter((l) => launchReady(l, now)).sort((a, b) => b.score - a.score)[0];
  if (launch) return { kind: 'launch', tone: 'go', mint: launch.mint, symbol: launch.symbol, score: launch.score, href: `#/launch/${launch.mint}` };

  const meme = memes
    .filter((r) => r?.screen?.level === 'passed' && !MEME_SKIP.has(r.plan?.stage))
    .sort((a, b) => (MEME_STAGE_RANK[b.plan?.stage] ?? 0) - (MEME_STAGE_RANK[a.plan?.stage] ?? 0))[0];
  if (meme) return { kind: 'meme', tone: 'go', mint: meme.mint, symbol: meme.symbol, plan: meme.plan || null, href: `#/meme/${encodeURIComponent(meme.mint)}` };

  return { kind: 'wait', tone: 'wait', counts: { perps: perps.length, launches: launches.length, memes: memes.length } };
}
