// Technical indicators. Every function returns an array aligned with its input;
// bars without enough history are NaN. Leading NaNs in the input (e.g. the MACD
// line) are skipped before seeding, so indicators can be chained.

const nanArray = (n) => new Array(n).fill(NaN);

function firstFinite(values) {
  for (let i = 0; i < values.length; i++) if (Number.isFinite(values[i])) return i;
  return values.length;
}

export function sma(values, period) {
  const n = values.length;
  const out = nanArray(n);
  const s = firstFinite(values);
  let sum = 0;
  for (let i = s; i < n; i++) {
    sum += values[i];
    if (i - s >= period) sum -= values[i - period];
    if (i - s >= period - 1) out[i] = sum / period;
  }
  return out;
}

// Exponential average seeded with the simple average of the first `period` values
// (TradingView convention).
function seededSmooth(values, period, alpha) {
  const n = values.length;
  const out = nanArray(n);
  const s = firstFinite(values);
  if (n - s < period) return out;
  let sum = 0;
  for (let i = s; i < s + period; i++) sum += values[i];
  let prev = sum / period;
  out[s + period - 1] = prev;
  for (let i = s + period; i < n; i++) {
    prev = values[i] * alpha + prev * (1 - alpha);
    out[i] = prev;
  }
  return out;
}

export const ema = (values, period) => seededSmooth(values, period, 2 / (period + 1));
// Wilder's moving average (RMA), used by RSI, ATR and ADX.
export const rma = (values, period) => seededSmooth(values, period, 1 / period);

function rsiValue(avgGain, avgLoss) {
  if (avgLoss === 0) return avgGain === 0 ? 50 : 100;
  return 100 - 100 / (1 + avgGain / avgLoss);
}

export function rsi(closes, period = 14) {
  const n = closes.length;
  const out = nanArray(n);
  if (n <= period) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) gain += d;
    else loss -= d;
  }
  let ag = gain / period;
  let al = loss / period;
  out[period] = rsiValue(ag, al);
  for (let i = period + 1; i < n; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * (period - 1) + (d > 0 ? d : 0)) / period;
    al = (al * (period - 1) + (d < 0 ? -d : 0)) / period;
    out[i] = rsiValue(ag, al);
  }
  return out;
}

export function macd(closes, fast = 12, slow = 26, signal = 9) {
  const ef = ema(closes, fast);
  const es = ema(closes, slow);
  const line = closes.map((_, i) => ef[i] - es[i]);
  const sig = ema(line, signal);
  const hist = line.map((v, i) => v - sig[i]);
  return { macd: line, signal: sig, hist };
}

export function trueRange(high, low, close) {
  return high.map((h, i) => (i === 0
    ? h - low[i]
    : Math.max(h - low[i], Math.abs(h - close[i - 1]), Math.abs(low[i] - close[i - 1]))));
}

export const atr = (high, low, close, period = 14) => rma(trueRange(high, low, close), period);

// Wilder's ADX with +DI/-DI. Directional movement starts at bar 1.
export function adx(high, low, close, period = 14) {
  const n = high.length;
  const tr = nanArray(n);
  const pdm = nanArray(n);
  const mdm = nanArray(n);
  for (let i = 1; i < n; i++) {
    tr[i] = Math.max(high[i] - low[i], Math.abs(high[i] - close[i - 1]), Math.abs(low[i] - close[i - 1]));
    const up = high[i] - high[i - 1];
    const down = low[i - 1] - low[i];
    pdm[i] = up > down && up > 0 ? up : 0;
    mdm[i] = down > up && down > 0 ? down : 0;
  }
  const str = rma(tr, period);
  const spdm = rma(pdm, period);
  const smdm = rma(mdm, period);
  const plusDI = nanArray(n);
  const minusDI = nanArray(n);
  const dx = nanArray(n);
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(str[i]) || str[i] === 0) continue;
    plusDI[i] = (100 * spdm[i]) / str[i];
    minusDI[i] = (100 * smdm[i]) / str[i];
    const sum = plusDI[i] + minusDI[i];
    dx[i] = sum === 0 ? 0 : (100 * Math.abs(plusDI[i] - minusDI[i])) / sum;
  }
  return { adx: rma(dx, period), plusDI, minusDI };
}

export function bollinger(closes, period = 20, mult = 2) {
  const n = closes.length;
  const mid = sma(closes, period);
  const upper = nanArray(n);
  const lower = nanArray(n);
  const width = nanArray(n);
  const std = nanArray(n);
  for (let i = period - 1; i < n; i++) {
    if (!Number.isFinite(mid[i])) continue;
    let ss = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const d = closes[j] - mid[i];
      ss += d * d;
    }
    const sd = Math.sqrt(ss / period);
    std[i] = sd;
    upper[i] = mid[i] + mult * sd;
    lower[i] = mid[i] - mult * sd;
    width[i] = mid[i] !== 0 ? (upper[i] - lower[i]) / mid[i] : NaN;
  }
  return { mid, upper, lower, width, std };
}

// Stochastic RSI on a 0-100 scale.
export function stochRsi(closes, rsiPeriod = 14, stochPeriod = 14, kSmooth = 3, dSmooth = 3) {
  const r = rsi(closes, rsiPeriod);
  const n = closes.length;
  const raw = nanArray(n);
  for (let i = stochPeriod - 1; i < n; i++) {
    let mn = Infinity;
    let mx = -Infinity;
    let ok = true;
    for (let j = i - stochPeriod + 1; j <= i; j++) {
      if (!Number.isFinite(r[j])) { ok = false; break; }
      if (r[j] < mn) mn = r[j];
      if (r[j] > mx) mx = r[j];
    }
    if (!ok) continue;
    raw[i] = mx === mn ? 50 : ((r[i] - mn) / (mx - mn)) * 100;
  }
  const k = sma(raw, kSmooth);
  const d = sma(k, dSmooth);
  return { raw, k, d };
}

// Volume-weighted average price anchored to each UTC day.
export function vwap(candles) {
  const out = new Array(candles.length);
  let day = null;
  let pv = 0;
  let vv = 0;
  candles.forEach((c, i) => {
    const d = Math.floor(c.t / 86_400_000);
    if (d !== day) { day = d; pv = 0; vv = 0; }
    const tp = (c.h + c.l + c.c) / 3;
    pv += tp * c.v;
    vv += c.v;
    out[i] = vv > 0 ? pv / vv : tp;
  });
  return out;
}

export function obv(closes, volumes) {
  const out = new Array(closes.length);
  let acc = 0;
  for (let i = 0; i < closes.length; i++) {
    if (i > 0) acc += Math.sign(closes[i] - closes[i - 1]) * volumes[i];
    out[i] = acc;
  }
  return out;
}

// Classic Supertrend: dir 1 = up (line under price), -1 = down (line above price).
export function supertrend(high, low, close, period = 10, mult = 3) {
  const n = close.length;
  const a = atr(high, low, close, period);
  const line = nanArray(n);
  const dir = new Array(n).fill(0);
  const lowerBand = nanArray(n);
  const upperBand = nanArray(n);
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(a[i])) continue;
    const hl2 = (high[i] + low[i]) / 2;
    let lb = hl2 - mult * a[i];
    let ub = hl2 + mult * a[i];
    const prevLb = i > 0 ? lowerBand[i - 1] : NaN;
    const prevUb = i > 0 ? upperBand[i - 1] : NaN;
    if (Number.isFinite(prevLb) && close[i - 1] > prevLb) lb = Math.max(lb, prevLb);
    if (Number.isFinite(prevUb) && close[i - 1] < prevUb) ub = Math.min(ub, prevUb);
    lowerBand[i] = lb;
    upperBand[i] = ub;
    const prevDir = (i > 0 && dir[i - 1]) || 1;
    let d = prevDir;
    if (prevDir === -1 && Number.isFinite(prevUb) && close[i] > prevUb) d = 1;
    else if (prevDir === 1 && Number.isFinite(prevLb) && close[i] < prevLb) d = -1;
    dir[i] = d;
    line[i] = d === 1 ? lb : ub;
  }
  return { line, dir, lower: lowerBand, upper: upperBand };
}

function rolling(values, period, pick) {
  const n = values.length;
  const out = nanArray(n);
  for (let i = period - 1; i < n; i++) {
    let v = values[i - period + 1];
    for (let j = i - period + 2; j <= i; j++) v = pick(v, values[j]);
    out[i] = v;
  }
  return out;
}

export const highest = (values, period) => rolling(values, period, Math.max);
export const lowest = (values, period) => rolling(values, period, Math.min);

export function donchian(high, low, period = 20) {
  const upper = highest(high, period);
  const lower = lowest(low, period);
  return { upper, lower, mid: upper.map((u, i) => (u + lower[i]) / 2) };
}

// Share (0-100) of the previous `period` values that are <= the current value.
export function percentRank(values, period) {
  const n = values.length;
  const out = nanArray(n);
  for (let i = period; i < n; i++) {
    if (!Number.isFinite(values[i])) continue;
    let cnt = 0;
    let ok = true;
    for (let j = i - period; j < i; j++) {
      if (!Number.isFinite(values[j])) { ok = false; break; }
      if (values[j] <= values[i]) cnt++;
    }
    if (ok) out[i] = (cnt / period) * 100;
  }
  return out;
}

// Current volume divided by the average of the previous `period` volumes.
export function relVolume(volumes, period = 20) {
  const n = volumes.length;
  const out = nanArray(n);
  for (let i = period; i < n; i++) {
    let s = 0;
    for (let j = i - period; j < i; j++) s += volumes[j];
    const avg = s / period;
    out[i] = avg > 0 ? volumes[i] / avg : NaN;
  }
  return out;
}
