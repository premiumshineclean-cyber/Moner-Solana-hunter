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

// `target` adds what each row makes there. The row marked `pick` is the highest
// leverage whose liquidation sits at least twice as far as the stop: a wick
// through the stop then still leaves the position alive.
export const PICK_RATIO = 2;
export function leverageTable({ entry, stop, side, maxLeverage, target = NaN, accountUsd = 1000, riskPct = 1, feePct = 0.095, fundingHourly = NaN, steps = LEVERAGE_STEPS } = {}) {
  if (!(entry > 0) || !(stop > 0) || !(maxLeverage >= 1) || (side !== 'long' && side !== 'short')) return null;
  const dir = side === 'long' ? 1 : -1;
  if (!((entry - stop) * dir > 0)) return null;
  const mmr = mmrFromMaxLeverage(maxLeverage);
  const stopPct = (Math.abs(entry - stop) / entry) * 100;
  const safeMax = maxSafeLeverage({ entry, stop, side, mmr, maxLeverage });
  const targetPct = target > 0 && (target - entry) * dir > 0 ? (Math.abs(target - entry) / entry) * 100 : NaN;
  const feePctRound = feePct * 2;
  const fundPct8h = Number.isFinite(fundingHourly) ? fundingHourly * 8 * 100 * dir : NaN;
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
      // On the margin put up, fees both ways included.
      stopRoe: -Math.min(100, (stopPct + feePctRound) * lev),
      targetRoe: Number.isFinite(targetPct) ? (targetPct - feePctRound) * lev : null,
      feeRoe: feePctRound * lev,
      fund8hRoe: Number.isFinite(fundPct8h) ? fundPct8h * lev : null,
    };
  });
  const safe = rows.filter((r) => r.status === 'safe');
  const pick = safe.filter((r) => r.ratio >= PICK_RATIO).pop() || safe[safe.length - 1] || null;
  for (const r of rows) r.pick = r === pick;
  return { entry, stop, side, stopPct, targetPct: Number.isFinite(targetPct) ? targetPct : null, maxLeverage, safeMax, pick: pick ? pick.lev : null, rows };
}
