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

export async function book(coin) {
  const b = await post({ type: 'l2Book', coin }, 2);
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
