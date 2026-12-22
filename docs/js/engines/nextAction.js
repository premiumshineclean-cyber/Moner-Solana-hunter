// The one decision the dashboard puts first: an open position near liquidation,
// then the best trade the scoring calls suitable for an entry, and otherwise to
// wait, with the closest trade and what it still lacks. It takes the same ranked
// picks and the same recommendation as the hunt, so the two screens can never
// tell the user different things about one trade.
import { verdictKey } from './score.js';

export function nextAction({ positions = [], liqAlertPct = 5, picks = [] } = {}) {
  const near = positions
    .filter((p) => Number.isFinite(p?.liqDistPct) && p.liqDistPct < liqAlertPct)
    .sort((a, b) => a.liqDistPct - b.liqDistPct)[0];
  if (near) return { kind: 'position', tone: 'danger', coin: near.coin, side: near.side, liqDistPct: near.liqDistPct, href: '#/positions' };
  const best = picks.find((p) => verdictKey(p) === 'enter');
  if (best) return { kind: 'trade', tone: 'go', pick: best, href: best.href };
  return { kind: 'wait', tone: 'wait', closest: picks[0] || null };
}
