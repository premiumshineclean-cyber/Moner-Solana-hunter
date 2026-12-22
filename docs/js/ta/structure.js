// Market structure from swing points. A pivot at bar i is only known once the
// `right` bars after it have closed (confirmedAt = i + right), so consumers must
// filter with pivotsKnownAt() to avoid look-ahead.

export function pivots(highs, lows, left = 3, right = 3) {
  const n = highs.length;
  const ph = [];
  const pl = [];
  for (let i = left; i < n - right; i++) {
    let isHigh = true;
    let isLow = true;
    for (let j = i - left; j < i; j++) {
      if (!(highs[i] > highs[j])) isHigh = false;
      if (!(lows[i] < lows[j])) isLow = false;
    }
    for (let j = i + 1; j <= i + right; j++) {
      if (!(highs[i] >= highs[j])) isHigh = false;
      if (!(lows[i] <= lows[j])) isLow = false;
    }
    if (isHigh) ph.push({ i, price: highs[i], confirmedAt: i + right });
    if (isLow) pl.push({ i, price: lows[i], confirmedAt: i + right });
  }
  return { highs: ph, lows: pl };
}

export function pivotsKnownAt(p, bar) {
  return {
    highs: p.highs.filter((x) => x.confirmedAt <= bar),
    lows: p.lows.filter((x) => x.confirmedAt <= bar),
  };
}

// 'up' = higher high and higher low, 'down' = lower high and lower low.
export function trendAt(p, bar) {
  const k = pivotsKnownAt(p, bar);
  if (k.highs.length < 2 || k.lows.length < 2) return 'range';
  const [h1, h2] = k.highs.slice(-2);
  const [l1, l2] = k.lows.slice(-2);
  if (h2.price > h1.price && l2.price > l1.price) return 'up';
  if (h2.price < h1.price && l2.price < l1.price) return 'down';
  return 'range';
}

export function lastSwing(p, bar) {
  const k = pivotsKnownAt(p, bar);
  return { high: k.highs.at(-1) || null, low: k.lows.at(-1) || null };
}

// Cluster known pivot prices within `tolerance` into levels; split around price.
export function levelsAt(p, bar, price, tolerance, maxEach = 4) {
  const k = pivotsKnownAt(p, bar);
  const pts = [...k.highs, ...k.lows].map((x) => x.price).sort((a, b) => a - b);
  const clusters = [];
  for (const v of pts) {
    const last = clusters.at(-1);
    if (last && v - last.max <= tolerance) {
      last.sum += v;
      last.count += 1;
      last.max = v;
    } else {
      clusters.push({ sum: v, count: 1, max: v });
    }
  }
  const levels = clusters.map((c) => ({ price: c.sum / c.count, touches: c.count }));
  const resistance = levels.filter((l) => l.price > price).sort((a, b) => a.price - b.price).slice(0, maxEach);
  const support = levels.filter((l) => l.price < price).sort((a, b) => b.price - a.price).slice(0, maxEach);
  return { support, resistance };
}

const FIB_RATIOS = ['0.236', '0.382', '0.5', '0.618', '0.786'];

// Retracement levels of a swing. 'up' swing (low → high) retraces downwards.
export function fibRetracement(low, high, dir = 'up') {
  const range = high - low;
  const out = {};
  for (const r of FIB_RATIOS) {
    out[r] = dir === 'up' ? high - range * Number(r) : low + range * Number(r);
  }
  return out;
}
