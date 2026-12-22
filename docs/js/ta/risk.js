// Risk maths for isolated-margin perps on Hyperliquid (the engine behind Phantom Perps).
// Maintenance margin = half of the initial margin at max leverage (Hyperliquid docs).

export const SAFETY_BUFFER = 1.5; // liquidation must sit at least 1.5x further than the stop

export const mmrFromMaxLeverage = (maxLeverage) => 1 / (2 * maxLeverage);

// Isolated position whose margin is notional / leverage:
// liq = price - side * margin_available / size / (1 - mmr * side)
export function liquidationPrice({ entry, leverage, side, mmr }) {
  if (side === 'long') return (entry * (1 - 1 / leverage)) / (1 - mmr);
  return (entry * (1 + 1 / leverage)) / (1 + mmr);
}

export const liqDistancePct = ({ entry, liq }) => (Math.abs(entry - liq) / entry) * 100;

export function maxSafeLeverage({ entry, stop, side, mmr, maxLeverage, buffer = SAFETY_BUFFER }) {
  const stopDist = Math.abs(entry - stop) / entry;
  const denom = side === 'long'
    ? buffer * stopDist * (1 - mmr) + mmr
    : buffer * stopDist * (1 + mmr) + mmr;
  const lev = Math.floor(1 / denom + 1e-9);
  return Math.max(1, Math.min(maxLeverage, lev));
}

export function positionSize({ balance, riskPct, entry, stop, leverage, feePct, maxLeverage }) {
  const fee = feePct / 100;
  const mmr = mmrFromMaxLeverage(maxLeverage);
  const side = stop < entry ? 'long' : 'short';
  const perUnitLoss = Math.abs(entry - stop) + fee * (entry + stop);
  let riskUsd = (balance * riskPct) / 100;
  let qty = perUnitLoss > 0 ? riskUsd / perUnitLoss : 0;
  let notional = qty * entry;
  let margin = notional / leverage;
  let cappedByBalance = false;
  if (margin > balance) {
    cappedByBalance = true;
    margin = balance;
    notional = margin * leverage;
    qty = notional / entry;
    riskUsd = qty * perUnitLoss;
  }
  const feesUsd = notional * fee * 2;
  const liqPrice = liquidationPrice({ entry, leverage, side, mmr });
  const liqDistPct = liqDistancePct({ entry, liq: liqPrice });
  const stopDistPct = (Math.abs(entry - stop) / entry) * 100;
  const safeLev = maxSafeLeverage({ entry, stop, side, mmr, maxLeverage });
  return {
    side,
    riskUsd,
    qty,
    notional,
    margin,
    feesUsd,
    feeOnMarginPct: margin > 0 ? (feesUsd / margin) * 100 : 0,
    liqPrice,
    liqDistPct,
    stopDistPct,
    maxSafeLeverage: safeLev,
    safe: leverage <= safeLev,
    liqBeforeStop: liqDistPct <= stopDistPct,
    cappedByBalance,
  };
}

// Positive = cost to the position holder. Hyperliquid funding is paid every hour.
export function fundingCost({ notional, hourlyRate, hours, side }) {
  return notional * hourlyRate * hours * (side === 'long' ? 1 : -1);
}

// Hyperliquid accepts a perp price with at most 5 significant figures and at most
// (6 - szDecimals) decimals; whole numbers are always accepted.
export function roundPx(px, szDecimals = 0) {
  if (!Number.isFinite(px) || px <= 0) return px;
  if (px >= 100000) return Math.round(px);
  const maxDec = Math.max(0, 6 - (Number.isFinite(szDecimals) ? szDecimals : 0));
  return Number(Number(px.toPrecision(5)).toFixed(maxDec));
}

export function rTargets(entry, stop, side, multiples = [1, 2, 3]) {
  const r = Math.abs(entry - stop);
  return multiples.map((m) => (side === 'long' ? entry + m * r : entry - m * r));
}
