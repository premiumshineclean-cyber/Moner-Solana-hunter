// Market context around one Phantom Perps market: who pays funding on each
// venue, whether one side is crowded, walls in the order book and the hours
// when the market moves most. Pure functions, no I/O.

export const apr = (hourly) => hourly * 24 * 365 * 100;

export function fundingSummary(history, now = Date.now()) {
  if (!history?.length) return null;
  const avg = (a) => (a.length ? a.reduce((s, x) => s + x.rate, 0) / a.length : null);
  const day = history.filter((x) => x.time >= now - 86400000);
  return {
    avg7d: avg(history),
    avg24h: avg(day),
    last: history[history.length - 1].rate,
    positiveShare: history.filter((x) => x.rate > 0).length / history.length,
  };
}

// A side is crowded when it pays at least 30% a year on Hyperliquid (about three
// times the 11% base rate); 100% a year is extreme. `confirmed` means Binance and
// Bybit lean the same way, `persistent` that the 7-day average does too.
export function crowding({ hlHourly, venues = [], avg7d = null, premium = null }) {
  if (!Number.isFinite(hlHourly)) return null;
  const a = apr(hlHourly);
  const others = venues.filter((v) => v.venue !== 'HlPerp' && Number.isFinite(v.hourly));
  const otherApr = others.length ? others.reduce((s, v) => s + apr(v.hourly), 0) / others.length : null;
  const side = a >= 30 ? 'long' : a <= -30 ? 'short' : null;
  const confirmed = Boolean(side && otherApr !== null && Math.sign(otherApr) === Math.sign(a) && Math.abs(otherApr) >= 10);
  const persistent = Boolean(side && Number.isFinite(avg7d) && Math.sign(avg7d) === Math.sign(a) && Math.abs(apr(avg7d)) >= 15);
  return {
    side,
    level: Math.abs(a) >= 100 ? 'extreme' : side ? 'high' : 'normal',
    apr: a,
    otherApr,
    confirmed,
    persistent,
    hlOnly: Boolean(side && otherApr !== null && !confirmed),
    premiumPct: Number.isFinite(premium) ? premium * 100 : null,
  };
}

// Depth within 0.5%, 1% and 2% of the mid price, and the biggest walls: single
// levels within 2% that hold at least three times the average level.
export function bookContext(book, mid) {
  if (!book?.bids?.length || !book?.asks?.length || !(mid > 0)) return null;
  const dist = (px) => ((px - mid) / mid) * 100;
  const depth = (lv, pct) => lv.filter((x) => Math.abs(dist(x.px)) <= pct).reduce((s, x) => s + x.px * x.sz, 0);
  const bands = [0.5, 1, 2].map((pct) => {
    const bid = depth(book.bids, pct);
    const ask = depth(book.asks, pct);
    return { pct, bid, ask, imbalance: bid + ask > 0 ? (bid - ask) / (bid + ask) : 0 };
  });
  const levels = [...book.bids.map((x) => ({ ...x, side: 'bid' })), ...book.asks.map((x) => ({ ...x, side: 'ask' }))]
    .map((x) => ({ side: x.side, px: x.px, usd: x.px * x.sz, distPct: dist(x.px) }))
    .filter((x) => Math.abs(x.distPct) <= 2);
  const avg = levels.length ? levels.reduce((s, x) => s + x.usd, 0) / levels.length : 0;
  const walls = levels.filter((x) => avg > 0 && x.usd >= avg * 3).sort((a, b) => b.usd - a.usd).slice(0, 3);
  return {
    bands,
    walls,
    spreadPct: ((book.asks[0].px - book.bids[0].px) / mid) * 100,
    reachPct: Math.max(...levels.map((x) => Math.abs(x.distPct)), 0),
  };
}

// Average candle range by hour of day (in the given time zone) over the last
// `days`, from the bars' open times. Needs at least 12 hours with data.
export function hourlyProfile(candles, { days = 60, tzOffsetMin = 0 } = {}) {
  if (!candles?.length) return null;
  const end = candles[candles.length - 1].t;
  const buckets = Array.from({ length: 24 }, () => ({ n: 0, range: 0, usd: 0 }));
  let first = end;
  for (const k of candles) {
    if (k.t < end - days * 86400000 || !(k.o > 0)) continue;
    first = Math.min(first, k.t);
    const h = ((Math.floor(k.t / 3600000 + tzOffsetMin / 60) % 24) + 24) % 24;
    const b = buckets[h];
    b.n += 1;
    b.range += ((k.h - k.l) / k.o) * 100;
    b.usd += (k.v || 0) * k.c;
  }
  const hours = buckets.map((b, h) => ({ h, n: b.n, range: b.n ? b.range / b.n : null, usd: b.n ? b.usd / b.n : null }));
  const ranked = hours.filter((x) => x.range !== null).sort((a, b) => b.range - a.range);
  if (ranked.length < 12) return null;
  return {
    hours,
    busiest: ranked.slice(0, 3).map((x) => x.h),
    quietest: ranked.slice(-3).reverse().map((x) => x.h),
    maxRange: ranked[0].range,
    minRange: ranked[ranked.length - 1].range,
    // Days the profile really covers: fewer than `days` when the candles are short.
    days: Math.max(1, Math.round((end - first) / 86400000)),
  };
}

// How a trade sits against the crowd: 'with' when it joins the side that pays high
// funding (it pays too, and the exit can get crowded), 'against' when it takes the
// other side and collects that funding.
export function crowdFit(side, crowd) {
  if (!side || !crowd?.side) return null;
  return crowd.side === side ? 'with' : 'against';
}

// Altcoins mostly follow Bitcoin: a trade against BTC's highest-timeframe trend
// swims against the whole market.
export function btcAgainst(side, btc) {
  if (!side || !btc || !btc.high) return false;
  return btc.high === (side === 'long' ? -1 : 1);
}
