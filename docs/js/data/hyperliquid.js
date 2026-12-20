// Hyperliquid public info API: the market data behind Phantom Perps.
// Read-only. Weights follow https://hyperliquid.gitbook.io (rate limits page).
import { fetchJSON, cached } from './http.js';
import { intervalMs } from '../ta/mtf.js';

export const INFO_URL = 'https://api.hyperliquid.xyz/info';
const post = (body, weight) => fetchJSON(INFO_URL, { source: 'hyperliquid', method: 'POST', body, weight });
const num = (x) => (x === null || x === undefined ? NaN : Number(x));

export async function markets() {
  return cached('hl:meta', 20_000, async () => {
    const [meta, ctxs] = await post({ type: 'metaAndAssetCtxs' }, 20);
    return meta.universe.map((u, i) => {
      const c = ctxs[i] || {};
      return {
        coin: u.name,
        index: i,
        szDecimals: u.szDecimals,
        maxLeverage: u.maxLeverage,
        onlyIsolated: Boolean(u.onlyIsolated),
        delisted: Boolean(u.isDelisted),
        markPx: num(c.markPx),
        midPx: num(c.midPx),
        oraclePx: num(c.oraclePx),
        prevDayPx: num(c.prevDayPx),
        dayNtlVlm: num(c.dayNtlVlm),
        openInterest: num(c.openInterest),
        funding: num(c.funding), // hourly rate
        premium: num(c.premium),
      };
    });
  });
}

// Closed candles only, oldest first. The last element of the API answer is the
// candle still forming; it is returned separately as `live`.
export async function candles(coin, tf, count) {
  const ms = intervalMs(tf);
  const endTime = Date.now();
  const startTime = endTime - ms * (count + 1);
  const n = Math.min(count + 1, 5000);
  const raw = await post({ type: 'candleSnapshot', req: { coin, interval: tf, startTime, endTime } }, 20 + Math.ceil(n / 60));
  const rows = (raw || []).map((k) => ({ t: k.t, T: k.T, o: num(k.o), h: num(k.h), l: num(k.l), c: num(k.c), v: num(k.v), n: k.n }));
  rows.sort((a, b) => a.t - b.t);
  let live = null;
  if (rows.length && rows[rows.length - 1].T >= Date.now()) live = rows.pop();
  return { candles: rows, live };
}

// nSigFigs (2-5) groups the 20 levels per side into wider price steps to see further.
export async function book(coin, nSigFigs = null) {
  const b = await post(nSigFigs ? { type: 'l2Book', coin, nSigFigs } : { type: 'l2Book', coin }, 2);
  const side = (lv) => (lv || []).map((x) => ({ px: num(x.px), sz: num(x.sz), n: x.n }));
  return { bids: side(b?.levels?.[0]), asks: side(b?.levels?.[1]), time: b?.time };
}

// Positions of an address (the Ethereum address Phantom uses for Perps).
export async function account(user) {
  const s = await post({ type: 'clearinghouseState', user }, 2);
  return {
    accountValue: num(s?.marginSummary?.accountValue),
    withdrawable: num(s?.withdrawable),
    positions: (s?.assetPositions || []).map(({ position: p }) => ({
      coin: p.coin,
      size: num(p.szi),
      side: num(p.szi) >= 0 ? 'long' : 'short',
      entryPx: num(p.entryPx),
      liquidationPx: num(p.liquidationPx),
      leverage: num(p.leverage?.value),
      marginType: p.leverage?.type,
      marginUsed: num(p.marginUsed),
      positionValue: num(p.positionValue),
      unrealizedPnl: num(p.unrealizedPnl),
      roe: num(p.returnOnEquity),
      fundingPaid: num(p.cumFunding?.sinceOpen),
    })),
  };
}

export async function mids() {
  return cached('hl:mids', 5_000, async () => {
    const m = await post({ type: 'allMids' }, 2);
    return Object.fromEntries(Object.entries(m || {}).map(([k, v]) => [k, num(v)]));
  });
}

// Open orders with their trigger details, to see whether a position has a stop.
export async function openOrders(user) {
  const rows = await post({ type: 'frontendOpenOrders', user }, 20);
  return (rows || []).map((o) => ({
    coin: o.coin,
    side: o.side === 'B' ? 'buy' : 'sell',
    limitPx: num(o.limitPx),
    sz: num(o.sz),
    origSz: num(o.origSz),
    isTrigger: Boolean(o.isTrigger),
    triggerPx: num(o.triggerPx),
    triggerCondition: o.triggerCondition || '',
    orderType: o.orderType || '',
    reduceOnly: Boolean(o.reduceOnly),
    isPositionTpsl: Boolean(o.isPositionTpsl),
    time: o.timestamp,
    oid: o.oid,
  }));
}

// The latest fills of an address (up to 2000), oldest first. Spot fills are left out.
export async function userFills(user) {
  const rows = await post({ type: 'userFills', user }, 60);
  return (rows || [])
    .filter((x) => typeof x.coin === 'string' && !x.coin.startsWith('@') && !x.coin.includes('/'))
    .map((x) => ({
      coin: x.coin,
      px: num(x.px),
      sz: num(x.sz),
      side: x.side === 'B' ? 'buy' : 'sell',
      time: x.time,
      startPosition: num(x.startPosition),
      dir: x.dir || '',
      closedPnl: num(x.closedPnl),
      fee: num(x.fee),
      builderFee: num(x.builderFee ?? 0),
      tid: x.tid,
      oid: x.oid,
    }))
    .sort((a, b) => a.time - b.time || (a.tid || 0) - (b.tid || 0));
}

// Funding each venue expects next, converted to an hourly rate: Hyperliquid,
// Binance and Bybit. Venues that do not list a coin are left out.
export async function predictedFundings() {
  return cached('hl:pf', 60_000, async () => {
    const rows = await post({ type: 'predictedFundings' }, 20);
    const out = {};
    for (const [coin, venues] of rows || []) {
      out[coin] = (venues || []).filter((v) => Array.isArray(v) && v[1]).map(([venue, v]) => {
        const hours = Number(v.fundingIntervalHours) || (venue === 'HlPerp' ? 1 : 8);
        return { venue, hourly: num(v.fundingRate) / hours, hours, next: v.nextFundingTime };
      });
    }
    return out;
  });
}

// Hourly funding of one market over the last days, oldest first.
export async function fundingHistory(coin, days = 7) {
  return cached(`hl:fh:${coin}:${days}`, 10 * 60_000, async () => {
    const startTime = Date.now() - days * 86400000;
    const rows = await post({ type: 'fundingHistory', coin, startTime }, 20 + Math.ceil((days * 24) / 20));
    return (rows || []).map((x) => ({ time: x.time, rate: num(x.fundingRate), premium: num(x.premium) })).sort((a, b) => a.time - b.time);
  });
}
