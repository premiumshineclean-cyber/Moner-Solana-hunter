// What each strategy promised in the backtest against what it did on paper.
// A strategy whose paper trades lose money after enough of them is paused:
// its signals stop showing as trades until the user turns it back on.
import { STRATEGIES } from '../ta/strategies.js';
import { statsR } from '../ta/backtest.js';

export const PAUSE = { minTrades: 20 };

// overrides: { [strategyId]: 'on' | 'off' } set by the user.
export function strategyBoard({ paper = [], pooled = null, overrides = {} } = {}) {
  return STRATEGIES.map((s) => {
    const closed = (paper || []).filter((t) => t && t.strategy === s.id && t.status === 'closed' && Number.isFinite(t.R));
    const live = statsR(closed.map((t) => t.R));
    const ov = overrides?.[s.id];
    const losing = live.n >= PAUSE.minTrades && !(live.expectancyR > 0);
    let status = 'active';
    if (ov === 'off') status = 'off';
    else if (losing) status = ov === 'on' ? 'forced' : 'paused';
    return { id: s.id, name: s.name, bt: pooled?.[s.id] || null, live, status, losing };
  });
}

export const pausedIds = (board) => new Set((board || []).filter((b) => b.status === 'paused' || b.status === 'off').map((b) => b.id));
