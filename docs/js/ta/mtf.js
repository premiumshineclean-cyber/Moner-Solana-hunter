// Timeframe helpers: build higher-timeframe candles from a base series and map
// each base bar to the last higher-timeframe bar that had already closed.

const UNIT_MS = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };

export function intervalMs(tf) {
  const m = /^(\d+)([mhdw])$/.exec(tf);
  if (!m) throw new Error(`unknown interval ${tf}`);
  return Number(m[1]) * UNIT_MS[m[2]];
}

export function aggregate(candles, baseTf, targetTf) {
  const baseMs = intervalMs(baseTf);
  const ms = intervalMs(targetTf);
  const perBucket = ms / baseMs;
  // Weeks start on Monday 00:00 UTC like exchange weekly candles (1970-01-01 was a Thursday).
  const offset = targetTf.endsWith('w') ? 4 * 86_400_000 : 0;
  const out = [];
  for (const c of candles) {
    const start = Math.floor((c.t - offset) / ms) * ms + offset;
    const last = out.at(-1);
    if (last && last.t === start) {
      last.h = Math.max(last.h, c.h);
      last.l = Math.min(last.l, c.l);
      last.c = c.c;
      last.v += c.v;
      last.count += 1;
    } else {
      out.push({ t: start, o: c.o, h: c.h, l: c.l, c: c.c, v: c.v, count: 1 });
    }
  }
  const nowBucketEnd = candles.length ? candles.at(-1).t + baseMs : 0;
  for (const b of out) b.complete = b.count >= perBucket || b.t + ms <= nowBucketEnd;
  return out;
}

// result[i] = index of the last higher-timeframe bar closed when base bar i closed, or -1.
export function closedHtfIndex(base, baseTf, htf, htfTf) {
  const baseMs = intervalMs(baseTf);
  const ms = intervalMs(htfTf);
  const out = new Int32Array(base.length).fill(-1);
  let k = -1;
  for (let i = 0; i < base.length; i++) {
    const closeT = base[i].t + baseMs;
    while (k + 1 < htf.length && htf[k + 1].t + ms <= closeT) k++;
    out[i] = k;
  }
  return out;
}
