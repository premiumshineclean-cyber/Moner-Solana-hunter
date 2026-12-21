// The leverage question in one table: on Phantom Perps (Hyperliquid), where
// would a 5x, 10x, 20x or 40x position be liquidated, and is that beyond the
// plan's stop? The size comes from the plan's risk (a share of the account lost
// at the stop), so the loss at the stop is the same at every leverage; leverage
// only changes the margin put up and how close liquidation sits.
import { liquidationPrice, liqDistancePct, mmrFromMaxLeverage, maxSafeLeverage, positionSize, SAFETY_BUFFER } from '../ta/risk.js';

export const LEVERAGE_STEPS = [5, 10, 20, 40];

export const LEV_STATUS_AR = {
  safe: 'آمنة: التصفية أبعد من الوقف بمسافة كافية',
  tight: 'ضيّقة: التصفية قريبة من الوقف، أي ذيل شمعة بيضربك',
  'liq-first': 'ممنوعة: بتتصفّى قبل ما يوصل السعر للوقف',
  unavailable: 'مش متاحة على هالعملة',
};

// Status of one leverage: the liquidation distance over the stop distance.
export function leverageStatus(liqPct, stopPct, buffer = SAFETY_BUFFER) {
  if (!(liqPct > 0) || !(stopPct > 0)) return 'liq-first';
  const ratio = liqPct / stopPct;
  if (ratio <= 1) return 'liq-first';
  if (ratio < buffer) return 'tight';
  return 'safe';
}

export function leverageTable({ entry, stop, side, maxLeverage, accountUsd = 1000, riskPct = 1, feePct = 0.095, steps = LEVERAGE_STEPS } = {}) {
  if (!(entry > 0) || !(stop > 0) || !(maxLeverage >= 1) || (side !== 'long' && side !== 'short')) return null;
  const dir = side === 'long' ? 1 : -1;
  if (!((entry - stop) * dir > 0)) return null;
  const mmr = mmrFromMaxLeverage(maxLeverage);
  const stopPct = (Math.abs(entry - stop) / entry) * 100;
  const safeMax = maxSafeLeverage({ entry, stop, side, mmr, maxLeverage });
  const rows = steps.map((lev) => {
    if (lev > maxLeverage) return { lev, status: 'unavailable', maxLeverage };
    const liq = liquidationPrice({ entry, leverage: lev, side, mmr });
    const liqPct = liqDistancePct({ entry, liq });
    const size = positionSize({ balance: accountUsd, riskPct, entry, stop, leverage: lev, feePct, maxLeverage });
    return {
      lev,
      status: leverageStatus(liqPct, stopPct),
      liq,
      liqPct,
      ratio: liqPct / stopPct,
      margin: size.margin,
      notional: size.notional,
      riskUsd: size.riskUsd,
      cappedByBalance: size.cappedByBalance,
    };
  });
  return { entry, stop, side, stopPct, maxLeverage, safeMax, rows };
}
