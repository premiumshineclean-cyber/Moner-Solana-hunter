// Offline stand-in for every API the app calls. Works in Node (tests, monitor
// dry run) and in the browser (the Playwright smoke test injects it). Prices
// are synthetic; shapes follow the live responses sampled during the build.
(function install(root) {
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function next() {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function gauss(rand) {
    const u = Math.max(rand(), 1e-12);
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
  }
  // kPEPE longs pay about 130% a year: a crowded market for the context panels.
  const HL_FUNDING = { BTC: 0.0000125, kPEPE: 0.00015 };
  const TF = { '5m': 3e5, '15m': 9e5, '1h': 36e5, '4h': 144e5, '1d': 864e5 };

  function series({ seed, price, ms, start, end, vol = 0.006 }) {
    const rand = mulberry32(seed);
    const first = Math.floor(start / ms) * ms;
    const out = [];
    let p = price;
    let drift = 0;
    let k = 0;
    for (let t = first; t <= end; t += ms, k++) {
      if (k % 150 === 0) drift = [0.0012, -0.0012, 0, 0.0006, -0.0006][Math.floor(rand() * 5)];
      const o = p;
      const c = o * Math.exp(drift + gauss(rand) * vol);
      const h = Math.max(o, c) * (1 + Math.abs(gauss(rand)) * vol * 0.35);
      const l = Math.min(o, c) * (1 - Math.abs(gauss(rand)) * vol * 0.35);
      out.push({ t, o, h, l, c, v: 1000 * Math.exp(gauss(rand) * 0.6) * (1 + (Math.abs(c - o) / o) * 200) });
      p = c;
    }
    return out;
  }

  const COINS = [
    { name: 'BTC', szDecimals: 5, maxLeverage: 40, price: 95000, seed: 11, vlm: 2.1e9 },
    { name: 'ETH', szDecimals: 4, maxLeverage: 25, price: 3400, seed: 3, vlm: 1.2e9 },
    { name: 'SOL', szDecimals: 2, maxLeverage: 20, price: 180, seed: 99, vlm: 4.5e8 },
    { name: 'HYPE', szDecimals: 2, maxLeverage: 10, price: 30, seed: 7, vlm: 3.1e8 },
    { name: 'DOGE', szDecimals: 0, maxLeverage: 20, price: 0.32, seed: 21, vlm: 1.4e8 },
    { name: 'kPEPE', szDecimals: 0, maxLeverage: 10, price: 0.012, seed: 5, vlm: 9e7, onlyIsolated: true },
    { name: 'OLDCOIN', szDecimals: 0, maxLeverage: 3, price: 1, seed: 1, vlm: 0, isDelisted: true },
  ];

  const mk = (p) => `${(p + '1'.repeat(44)).slice(0, 40)}pump`;
  const M = { pass: mk('Gm1Pass'), rug: mk('RugMint'), wash: mk('WashTrade'), young: mk('Young'), moon: mk('Moon'), nosoc: mk('NoSoc') };
  const PAIR = (p) => `${(p + 'Pair' + '1'.repeat(44)).slice(0, 44)}`;

  function pairs(now) {
    const base = (mint, sym, extra) => Object.assign({
      chainId: 'solana', dexId: 'raydium', url: `https://dexscreener.com/solana/${PAIR(sym)}`, pairAddress: PAIR(sym),
      baseToken: { address: mint, name: `${sym} Coin`, symbol: sym }, quoteToken: { address: 'So11111111111111111111111111111111111111112', symbol: 'SOL' },
      priceNative: '0.0000003', priceUsd: '0.000055',
      txns: { m5: { buys: 40, sells: 30 }, h1: { buys: 420, sells: 300 }, h6: { buys: 2000, sells: 1600 }, h24: { buys: 6000, sells: 5200 } },
      volume: { m5: 4000, h1: 40000, h6: 180000, h24: 420000 },
      priceChange: { m5: 1.2, h1: 12, h6: 40, h24: 90 },
      liquidity: { usd: 60000, base: 1, quote: 1 }, fdv: 62000, marketCap: 62000,
      pairCreatedAt: now - 5 * 36e5,
      info: { imageUrl: 'https://cdn.dexscreener.com/cms/images/x?width=64', websites: [{ label: 'Website', url: 'https://example.org' }], socials: [{ type: 'twitter', url: 'https://x.com/example' }, { type: 'telegram', url: 'https://t.me/example' }] },
      boosts: { active: 1 },
    }, extra);
    const pass = base(M.pass, 'GMPASS', { dexId: 'pumpfun', liquidity: undefined });
    delete pass.liquidity;
    // Half of each pool is SOL, as in a real constant-product pool.
    const pooled = (p) => {
      if (p.liquidity) p.liquidity.quote = p.liquidity.usd / 2 / (Number(p.priceUsd) / Number(p.priceNative));
      return p;
    };
    return [
      pass,
      base(M.rug, 'RUGME', { liquidity: { usd: 30000 }, marketCap: 300000, fdv: 300000, priceUsd: '0.0003' }),
      base(M.wash, 'WASH', { dexId: 'meteora', liquidity: { usd: 80000 }, marketCap: 500000, fdv: 500000, volume: { m5: 9000, h1: 90000, h6: 900000, h24: 4000000 }, priceChange: { m5: 0, h1: 5, h6: 3, h24: 8 }, priceUsd: '0.0005' }),
      base(M.young, 'YOUNG', { dexId: 'pumpfun', pairCreatedAt: now - 3 * 6e4 }),
      base(M.moon, 'MOON', { liquidity: { usd: 200000 }, marketCap: 2e6, fdv: 2e6, priceChange: { m5: 20, h1: 150, h6: 260, h24: 300 }, priceUsd: '0.002' }),
      base(M.nosoc, 'NOSOC', { liquidity: { usd: 45000 }, marketCap: 150000, fdv: 150000, info: undefined, priceUsd: '0.00015' }),
      Object.assign(base(M.pass, 'GMPASS', { dexId: 'raydium', pairAddress: PAIR('GMSMALL'), liquidity: { usd: 900 }, volume: { h24: 10 } })),
    ].map(pooled);
  }

  const SPL = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
  function rug(mint) {
    const holders = (big) => [
      { address: 'CurveATA1111111111111111111111111111111111', owner: PAIR('GMPASS'), amount: 1, pct: 70, insider: false },
      { address: 'Whale111111111111111111111111111111111111', owner: 'WhaleOwner1111111111111111111111111111111', amount: 1, pct: big, insider: false },
      ...Array.from({ length: 14 }, (_, k) => ({ address: `H${k}${'1'.repeat(40)}`, owner: `HO${k}${'1'.repeat(39)}`, amount: 1, pct: 1.1, insider: k === 0 })),
    ];
    const common = {
      mint, tokenProgram: SPL, creator: 'Creator1111111111111111111111111111111111',
      creatorBalance: 3e13, token: { mintAuthority: null, freezeAuthority: null, supply: 1e15, decimals: 6 },
      mintAuthority: null, freezeAuthority: null, tokenMeta: { mutable: false },
      knownAccounts: { [PAIR('GMPASS')]: { name: 'Pump Fun', type: 'AMM' } },
      markets: [{ pubkey: PAIR('GMPASS'), marketType: 'pump_fun', lp: { lpLockedPct: 0 } }],
      totalHolders: 640, rugged: false, risks: [], score_normalised: 12, topHolders: holders(6.2),
    };
    if (mint === M.rug) return { ...common, mintAuthority: 'Auth11111111111111111111111111111111111111', markets: [{ pubkey: PAIR('RUGME'), marketType: 'raydium', lp: { lpLockedPct: 100 } }], risks: [{ name: 'Mint Authority still enabled', level: 'danger', description: 'More tokens can be minted' }], score_normalised: 80 };
    if (mint === M.moon) return { ...common, tokenProgram: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', token_extensions: { transferFeeConfig: {} }, transferFee: { pct: 5 }, markets: [{ pubkey: PAIR('MOON'), marketType: 'raydium', lp: { lpLockedPct: 100 } }], knownAccounts: {}, topHolders: holders(4).slice(1) };
    if (mint === M.wash || mint === M.nosoc) return { ...common, markets: [{ pubkey: PAIR('X'), marketType: 'raydium', lp: { lpLockedPct: 99 } }], knownAccounts: {}, topHolders: holders(3).slice(1) };
    return common;
  }

  // 5-minute candles for the pass token: impulse 2e-5 → 1e-4, then a pullback into the 0.5-0.618 zone.
  function memeCandles(now) {
    const ms = 3e5;
    const end = Math.floor(now / ms) * ms;
    const rand = mulberry32(42);
    const out = [];
    for (let k = 0; k < 288; k++) {
      const t = end - (287 - k) * ms;
      let mid;
      if (k < 120) mid = 2e-5 * (1 + 0.1 * Math.sin(k / 7));
      else if (k < 180) mid = 2e-5 + ((k - 120) / 60) * 8e-5;
      else mid = 1e-4 - ((k - 180) / 107) * 4.5e-5;
      const o = mid * (1 + (rand() - 0.5) * 0.03);
      const c = mid * (1 + (rand() - 0.5) * 0.03);
      out.push([t / 1000, o, Math.max(o, c) * 1.01, Math.min(o, c) * 0.99, c, 5000 + rand() * 4000]);
    }
    out[out.length - 1][4] = 5.5e-5;
    return out.reverse();
  }

  const candleCache = {};
  function coinCandles(coin, tf, start, end) {
    const c = COINS.find((x) => x.name === coin);
    const ms = TF[tf];
    const key = `${coin}:${tf}`;
    if (!candleCache[key]) {
      const span = 2100 * ms;
      candleCache[key] = series({ seed: c.seed + ms, price: c.price, ms, start: end - span, end });
    }
    return candleCache[key].filter((k) => k.t >= Math.floor(start / ms) * ms && k.t <= end);
  }

  function hl(body, now) {
    if (body.type === 'metaAndAssetCtxs') {
      const universe = COINS.map((c) => ({ name: c.name, szDecimals: c.szDecimals, maxLeverage: c.maxLeverage, ...(c.onlyIsolated ? { onlyIsolated: true } : {}), ...(c.isDelisted ? { isDelisted: true } : {}) }));
      const ctxs = COINS.map((c) => {
        const s = coinCandles(c.name, '1h', now - 30 * 36e5, now);
        const last = s[s.length - 1];
        const prev = s[Math.max(0, s.length - 25)];
        return { dayNtlVlm: String(c.vlm), funding: String(HL_FUNDING[c.name] ?? -0.000004), impactPxs: [String(last.c), String(last.c)], markPx: String(last.c), midPx: String(last.c), openInterest: '12345.6', oraclePx: String(last.c), premium: '0.0001', prevDayPx: String(prev.c) };
      });
      return [{ universe, marginTables: [], collateralToken: 0 }, ctxs];
    }
    if (body.type === 'candleSnapshot') {
      const { coin, interval, startTime, endTime } = body.req;
      return coinCandles(coin, interval, startTime, endTime).map((k) => ({ t: k.t, T: k.t + TF[interval] - 1, s: coin, i: interval, o: String(k.o), c: String(k.c), h: String(k.h), l: String(k.l), v: String(k.v), n: 100 }));
    }
    if (body.type === 'l2Book') {
      const px = coinCandles(body.coin, '1h', now - 36e5 * 3, now).at(-1).c;
      const lv = (dir) => Array.from({ length: 20 }, (_, k) => ({ px: String(px * (1 + dir * (k + 1) * 0.0002)), sz: String(dir < 0 ? 3 + k * 0.1 : 2 + k * 0.1), n: 3 }));
      return { coin: body.coin, time: now, levels: [lv(-1), lv(1)] };
    }
    // The account holds a 20x BTC long opened just under the mock market price, so the
    // advisor sees the same price the rest of the app does.
    const btcMark = () => coinCandles('BTC', '1h', now - 36e5 * 3, now).at(-1).c;
    const btcEntry = () => Math.round(btcMark() * 0.985);
    if (body.type === 'clearinghouseState') {
      const mark = btcMark();
      const entry = btcEntry();
      const value = 0.01 * mark;
      const upnl = 0.01 * (mark - entry);
      return { marginSummary: { accountValue: '1250.5' }, withdrawable: '400.1', assetPositions: [{ type: 'oneWay', position: { coin: 'BTC', szi: '0.01', entryPx: String(entry), liquidationPx: String(Math.round(entry * 0.9625)), leverage: { type: 'isolated', value: 20 }, marginUsed: (value / 20).toFixed(2), positionValue: value.toFixed(2), unrealizedPnl: upnl.toFixed(2), returnOnEquity: (upnl / (value / 20)).toFixed(4), cumFunding: { sinceOpen: '0.4' } } }] };
    }
    if (body.type === 'frontendOpenOrders') {
      return [{ coin: 'BTC', side: 'A', limitPx: String(Math.round(btcEntry() * 1.05)), sz: '0.01', oid: 11, timestamp: now - 36e5, triggerCondition: 'N/A', isTrigger: false, triggerPx: '0.0', orderType: 'Limit', reduceOnly: true, isPositionTpsl: false, origSz: '0.01', tif: 'Gtc' }];
    }
    if (body.type === 'userFills') {
      const d = 864e5;
      const f = (coin, side, px, sz, start, pnl, t) => ({ coin, side, px: String(px), sz: String(sz), startPosition: String(start), closedPnl: String(pnl), fee: String((px * sz * 0.00045).toFixed(4)), builderFee: String((px * sz * 0.0005).toFixed(4)), time: now - t, tid: t, oid: t, dir: '', crossed: true, feeToken: 'USDC', hash: '0x' });
      return [
        f('ETH', 'B', 3000, 1, 0, 0, 9 * d), f('ETH', 'A', 3100, 1, 1, 100, 8.9 * d),
        f('SOL', 'A', 150, 10, 0, 0, 8 * d), f('SOL', 'B', 155, 10, -10, -50, 7.8 * d),
        f('ETH', 'B', 3050, 1, 0, 0, 6 * d), f('ETH', 'A', 3000, 1, 1, -50, 5.9 * d),
        f('SOL', 'B', 140, 10, 0, 0, 5 * d), f('SOL', 'A', 152, 10, 10, 120, 4.5 * d),
        f('SOL', 'A', 151, 10, 0, 0, 3 * d), f('SOL', 'B', 154, 10, -10, -30, 2.9 * d),
        f('BTC', 'B', btcEntry(), 0.01, 0, 0, 0.5 * d),
        // A loss closed minutes ago: about 4% of the account, past the 3% daily limit.
        f('HYPE', 'B', 30, 10, 0, 0, 20 * 6e4), f('HYPE', 'A', 25, 10, 10, -50, 5 * 6e4),
        f('@107', 'B', 1, 5, 0, 0, 0.4 * d),
      ];
    }
    if (body.type === 'predictedFundings') {
      return COINS.map((c, k) => [c.name, [
        ['BinPerp', { fundingRate: String(0.0001 + k * 0.00002), nextFundingTime: now + 36e5, fundingIntervalHours: 8 }],
        ['HlPerp', { fundingRate: String(HL_FUNDING[c.name] ?? -0.000004), nextFundingTime: now + 6e5, fundingIntervalHours: 1 }],
        k % 3 ? ['BybitPerp', { fundingRate: '0.00008', nextFundingTime: now + 36e5, fundingIntervalHours: 8 }] : null,
      ].filter(Boolean)]);
    }
    if (body.type === 'fundingHistory') {
      return Array.from({ length: 168 }, (_, k) => ({ coin: body.coin, fundingRate: String(0.0000125 * (1 + Math.sin(k / 9))), premium: '0.0001', time: now - (168 - k) * 36e5 }));
    }
    if (body.type === 'allMids') return Object.fromEntries(COINS.map((c) => [c.name, String(coinCandles(c.name, '1h', now - 36e5 * 3, now).at(-1).c)]));
    return null;
  }

  // --- launch radar: PumpPortal stream, IPFS metadata, launch pairs, Solana RPC ---
  const lm = (p) => `${`${p}${'1'.repeat(40)}`.slice(0, 40)}pump`;
  // Addresses that behave like real ones (see isOnCurve in radar.js): wallets
  // are ed25519 keys on the curve, a bonding curve ('Crv…') is a program-derived
  // address off it. The last characters are bumped until that holds.
  const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  const FP = 2n ** 255n - 19n;
  const ED_D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n;
  const powMod = (b, e, m) => { let r = 1n; let x = b % m; for (let k = e; k > 0n; k >>= 1n) { if (k & 1n) r = (r * x) % m; x = (x * x) % m; } return r; };
  function onCurve(s) {
    let n = 0n;
    for (const ch of s) n = n * 58n + BigInt(B58.indexOf(ch));
    if (n < 2n ** 248n || n >= 2n ** 256n) return null;
    let y = 0n;
    for (let i = 0; i < 32; i++) { y = (y << 8n) | (n & 255n); n >>= 8n; }
    y = (y & ((1n << 255n) - 1n)) % FP;
    const y2 = (y * y) % FP;
    const w = (((y2 - 1n + FP) % FP) * ((ED_D * y2 + 1n) % FP)) % FP;
    return w === 0n || powMod(w, (FP - 1n) / 2n, FP) === 1n;
  }
  const enc = (k) => { let s = ''; let v = k; do { s = B58[v % 58] + s; v = Math.floor(v / 58); } while (v > 0); return s; };
  const la = (p, off = /^Crv/.test(p)) => {
    for (let k = 0; ; k++) {
      const tail = enc(k);
      const s = `${p}${'1'.repeat(43)}`.slice(0, 43 - tail.length) + tail;
      if (onCurve(s) === !off) return s;
    }
  };
  const LAUNCHES = [
    { key: 'good', mint: lm('GdCat'), dev: la('DevGd'), curve: la('CrvGd'), name: 'Good Cat', symbol: 'GCAT', devBuy: 30e6, bundle: [15e6, 10e6], sniper: 20e6, meta: { description: 'A cat with a plan', twitter: 'https://x.com/goodcat', telegram: 'https://t.me/goodcat', website: 'https://goodcat.example' } },
    { key: 'ser1', mint: lm('Ser1A'), dev: la('DevSr'), curve: la('CrvSa'), name: 'Pepe Moon', symbol: 'PMOON', devBuy: 10e6, bundle: [80e6, 60e6], sniper: 50e6, meta: {} },
    { key: 'ser2', mint: lm('Ser2B'), dev: la('DevSr'), curve: la('CrvSb'), name: 'Doge Sun', symbol: 'DSUN', devBuy: 10e6, bundle: [80e6, 60e6], sniper: 50e6, meta: {} },
    { key: 'ser3', mint: lm('Ser3C'), dev: la('DevSr'), curve: la('CrvSc'), name: 'Shib Star', symbol: 'SSTAR', devBuy: 10e6, bundle: [80e6, 60e6], sniper: 50e6, meta: {} },
    { key: 'bigdev', mint: lm('BigDv'), dev: la('DevBg'), curve: la('CrvBg'), name: 'Whale Dev', symbol: 'WDEV', devBuy: 250e6, bundle: [], sniper: 0, meta: { twitter: 'https://x.com/someone/status/123' } },
    { key: 'clone', mint: lm('GdCt2'), dev: la('DevC2'), curve: la('CrvC2'), name: 'Good Cat', symbol: 'GCAT', devBuy: 20e6, bundle: [5e6], sniper: 5e6, meta: {} },
    { key: 'kw', mint: lm('MckKw'), dev: la('DevKw'), curve: la('CrvKw'), name: 'Mock Kitty', symbol: 'MOCKCAT', devBuy: 15e6, bundle: [5e6], sniper: 5e6, sold: true, meta: { description: 'mock kitty to the moon', telegram: 'https://t.me/mockkitty' } },
  ];
  const LAUNCH = Object.fromEntries(LAUNCHES.map((x) => [x.mint, x]));
  const LAUNCH_BY_KEY = Object.fromEntries(LAUNCHES.map((x) => [x.key, x]));
  const WALLET = la('Wa1Smart');
  let walletCalls = 0;

  function createEvent(x) {
    const left = 1_073_000_000 - x.devBuy;
    const vSol = (30 * 1_073_000_000) / left;
    return { signature: `${x.key}-create`, mint: x.mint, traderPublicKey: x.dev, txType: 'create', initialBuy: x.devBuy, solAmount: +(vSol - 30).toFixed(4), bondingCurveKey: x.curve, vTokensInBondingCurve: left, vSolInBondingCurve: +vSol.toFixed(4), marketCapSol: +((vSol / left) * 1e9).toFixed(4), name: x.name, symbol: x.symbol, uri: `https://ipfs.mock/ipfs/${x.key}`, pool: 'pump' };
  }
  const MIGRATION = { signature: 'good-migrate', mint: LAUNCHES[0].mint, txType: 'migrate', pool: 'pump-amm' };

  // Stands in for PumpPortal's WebSocket: after the subscriptions it sends every
  // mock launch once, then one migration, then stays quiet.
  class MockWebSocket {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.sent = [];
      MockWebSocket.instances.push(this);
      setTimeout(() => {
        if (this.readyState !== 0) return;
        this.readyState = 1;
        if (this.onopen) this.onopen({});
      }, 5);
    }

    send(data) {
      this.sent.push(data);
      let m;
      try { m = JSON.parse(data); } catch { return; }
      if (m.method === 'subscribeNewToken') {
        this.emit({ message: 'Successfully subscribed to token creation events.' }, 5);
        LAUNCHES.forEach((x, i) => this.emit(createEvent(x), 20 + i * 15));
      }
      if (m.method === 'subscribeMigration') {
        this.emit({ message: 'Successfully subscribed to migration events.' }, 6);
        this.emit(MIGRATION, 400);
      }
    }

    emit(obj, ms) {
      setTimeout(() => { if (this.readyState === 1 && this.onmessage) this.onmessage({ data: JSON.stringify(obj) }); }, ms);
    }

    close() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      setTimeout(() => { if (this.onclose) this.onclose({ code: 1000 }); }, 0);
    }
  }
  MockWebSocket.instances = [];

  function launchPair(x, now) {
    return {
      chainId: 'solana', dexId: 'pumpfun', url: `https://dexscreener.com/solana/${x.mint}`, pairAddress: `${x.mint.slice(0, 30)}Pair`,
      baseToken: { address: x.mint, name: x.name, symbol: x.symbol }, quoteToken: { symbol: 'SOL' },
      priceUsd: '0.00004', priceNative: '0.0000002',
      txns: { m5: { buys: 60, sells: 25 }, h1: { buys: 300, sells: 140 } }, volume: { m5: 9000, h1: 40000 },
      priceChange: { m5: 35, h1: 120 }, liquidity: { usd: 12000 }, marketCap: 40000, fdv: 40000, pairCreatedAt: now - 5 * 60_000,
    };
  }

  const tokenBal = (mint, owner, amount, accountIndex) => ({ ...(accountIndex === undefined ? {} : { accountIndex }), mint, owner, uiTokenAmount: { amount: String(Math.round(amount * 1e6)), decimals: 6, uiAmount: amount, uiAmountString: String(amount) } });
  const payerOf = (k, ...more) => ({ transaction: { message: { accountKeys: [k, ...more].map((pubkey, i) => ({ pubkey, signer: i === 0, writable: true })) } } });
  const holderOwner = (x, tag) => (tag === 'Curve' ? x.curve : tag === 'Dev' ? x.dev : tag === 'Snp' ? la(`Snp${x.key}`) : la(`Bnd${tag}${x.key}`));

  function launchSigs(x) {
    const s = (sfx, slot) => ({ signature: `${x.key}-${sfx}`, slot, err: null, blockTime: 1_700_000_000 + slot });
    return [s('n2', 1009), s('n1', 1008), ...(x.sniper ? [s('s1', 1002)] : []), ...x.bundle.map((_, i) => s(`b${i}`, 1000)).reverse(), s('create', 1000)];
  }

  function launchTx(sig) {
    if (/^walsig\d+$/.test(sig)) {
      const good = LAUNCHES[0].mint;
      return { ...payerOf(WALLET), meta: { err: null, preTokenBalances: [tokenBal('So11111111111111111111111111111111111111112', WALLET, 2)], postTokenBalances: [tokenBal('So11111111111111111111111111111111111111112', WALLET, 1.5), tokenBal(good, WALLET, 5e6)] } };
    }
    const [key, sfx] = sig.split('-');
    const x = LAUNCH_BY_KEY[key];
    if (!x) return null;
    if (sfx === 'create') return { ...payerOf(x.dev), meta: { err: null, preTokenBalances: [], postTokenBalances: [tokenBal(x.mint, x.curve, 1e9 - x.devBuy), tokenBal(x.mint, x.dev, x.devBuy)] } };
    // Base58 has no 0 or l: the account is named by the launch's place in the list and a letter.
    const ata = la(`Ata${LAUNCHES.indexOf(x) + 1}b${'ABCDEFGH'[Number(sfx.slice(1)) || 0]}`, true);
    const buyer = (owner, amount) => ({ ...payerOf(owner, ata), meta: { err: null, preTokenBalances: [tokenBal(x.mint, x.curve, 5e8)], postTokenBalances: [tokenBal(x.mint, x.curve, 5e8 - amount), tokenBal(x.mint, owner, amount, 1)] } });
    if (sfx[0] === 'b') return buyer(holderOwner(x, `B${sfx.slice(1)}`), x.bundle[Number(sfx.slice(1))]);
    if (sfx === 's1') return buyer(holderOwner(x, 'Snp'), x.sniper);
    return buyer(la(`Byr${sfx}${key}`), 1e6);
  }

  function launchHolders(x) {
    const rows = [['Curve', 1e9 - x.devBuy - x.bundle.reduce((a, b) => a + b, 0) - x.sniper], ['Dev', x.sold ? 0 : x.devBuy], ...x.bundle.map((a, i) => [`B${i}`, a]), ['Snp', x.sniper]];
    return rows.filter(([, a]) => a > 0).sort((a, b) => b[1] - a[1]).map(([tag, a]) => ({ address: `${x.key}${tag}Ata`, amount: String(a * 1e6), decimals: 6, uiAmount: a, uiAmountString: String(a) }));
  }

  function rpc(body) {
    const ok = (result) => ({ jsonrpc: '2.0', id: body.id, result });
    const [a0, a1] = body.params || [];
    switch (body.method) {
      case 'getSignaturesForAddress': {
        if (LAUNCH[a0]) return ok(launchSigs(LAUNCH[a0]));
        if (a0 === WALLET) {
          walletCalls += 1;
          const out = [];
          for (let k = walletCalls; k >= Math.max(1, walletCalls - 3); k--) out.push({ signature: `walsig${k}`, slot: 3000 + k, err: null, blockTime: 1_700_000_000 + k });
          return ok(out);
        }
        return ok([]);
      }
      case 'getTransaction': return ok(launchTx(a0));
      case 'getTokenSupply': return ok({ context: { slot: 1 }, value: { amount: '1000000000000000', decimals: 6, uiAmount: 1e9, uiAmountString: '1000000000' } });
      case 'getTokenLargestAccounts': return ok({ value: LAUNCH[a0] ? launchHolders(LAUNCH[a0]) : [] });
      case 'getMultipleAccounts': return ok({ value: (a0 || []).map((addr) => {
        // A mint account: who may still print or freeze.
        const mk = Object.keys(M).find((k) => M[k] === addr);
        if (mk) return { owner: SPL, data: { program: 'spl-token', parsed: { type: 'mint', info: { decimals: 6, isInitialized: true, supply: '1000000000000000', mintAuthority: mk === 'rug' ? 'Auth11111111111111111111111111111111111111' : null, freezeAuthority: null } } } };
        // A bundle buyer's token account: it still holds half of what it bought.
        const b = addr.match(/^Ata(\d)b([A-H])/);
        if (b) {
          const lx = LAUNCHES[Number(b[1]) - 1];
          return { data: { parsed: { info: { mint: lx.mint, tokenAmount: tokenBal(lx.mint, '', lx.bundle['ABCDEFGH'.indexOf(b[2])] / 2).uiTokenAmount } } } };
        }
        const x = LAUNCHES.find((l) => addr.startsWith(l.key));
        return x ? { data: { parsed: { info: { owner: holderOwner(x, addr.slice(x.key.length, -3)) } } } } : null;
      }) });
      default: return undefined;
    }
  }

  // What the watcher on Railway serves the app: monitor/hunter.mjs's snapshot().
  function watcherSnapshot(now) {
    const MIN = 60000;
    const lev = { entry: 100000, stop: 98000, side: 'long', stopPct: 2, maxLeverage: 40, safeMax: 25, rows: [
      { lev: 5, status: 'safe', liq: 80500, liqPct: 19.5, ratio: 9.7, margin: 2500, notional: 12500, riskUsd: 10, cappedByBalance: true },
      { lev: 10, status: 'safe', liq: 90500, liqPct: 9.5, ratio: 4.7, margin: 1250, notional: 12500, riskUsd: 10, cappedByBalance: false },
      { lev: 20, status: 'safe', liq: 95500, liqPct: 4.5, ratio: 2.2, margin: 625, notional: 12500, riskUsd: 10, cappedByBalance: false },
      { lev: 40, status: 'liq-first', liq: 98000, liqPct: 2, ratio: 1, margin: 312, notional: 12500, riskUsd: 10, cappedByBalance: false },
    ] };
    const perpPick = { id: 'perp:BTC:trend', kind: 'perp', title: 'BTC', score: 71, href: '#/perp/BTC', side: 'long', strategy: 'trend', strategyName: 'اتجاه', quality: 'strong',
      parts: [{ key: 'quality', label: 'الاستراتيجية قوية بالباكتست', pts: 40 }, { key: 'oos', label: 'آخر فترة (خارج التدريب): +0.25R لكل صفقة على 40 صفقة', pts: 10 }, { key: 'late', label: 'السعر مشي 0.10R من الإشارة', pts: -0.6 }],
      plan: { side: 'long', entry: 100000, limitEntry: 99800, stop: 98000, stopPct: 2, target: 104000, rrNet: 1.8, maxLeverage: 40, safeLeverage: 25, leverage: 10, liq: 90500, liqPct: 9.5 }, lev };
    const memePick = { id: `meme:${M.pass}`, kind: 'meme', title: 'GMPASS', score: 58, href: `#/meme/${M.pass}`, mint: M.pass,
      parts: [{ key: 'safety', label: 'اجتازت الفحص الأمني', pts: 25 }, { key: 'stage', label: 'داخل منطقة الدخول والحجم يرجع', pts: 20 }],
      plan: { stage: 'zone', stageText: 'داخل منطقة الدخول والحجم يرجع', entry: 0.0011, stop: 0.0008, slPct: 27, zone: { lo: 0.001, hi: 0.0012 } } };
    const closedSpot = (i, pnl, half, reason) => ({ id: `launch:S${i}:${now}`, kind: i % 2 ? 'launch' : 'meme', mint: `${M.pass.slice(0, 30)}S${i}`, symbol: `SPOT${i}`, entry: 0.0001, at: now - (90 + i) * MIN, last: 0.0001, stop: 0.00007, half, status: 'closed', exitAt: now - (30 + i) * MIN, exitReason: reason, pnlPct: pnl });
    return {
      v: 1, at: now,
      server: { startedAt: now - 26 * 60 * MIN, version: 'abc1234def', persistent: true },
      radar: { state: 'open', counts: { create: 840 }, early: {}, hour: 37, lastAt: now - 5000 },
      scans: { at: now - 3 * MIN, perpsAt: now - 3 * MIN, memesAt: now - 3 * MIN, universe: 21, perps: 21, memes: 8 },
      picks: { at: now - 3 * MIN, list: [perpPick, memePick], compare: ['صفقة الرافعة إلها سجل مجرّب على سوقها، والميم كوين لا.', 'الفرق 13 نقطة (71 مقابل 58)'], counts: { perp: 1, launch: 0, meme: 1 } },
      paper: {
        perps: {
          stats: { n: 4, wins: 3, winRate: 75, expectancyR: 0.6, totalR: 2.4, maxDrawdownR: 1 },
          board: [{ id: 'trend', name: 'اتجاه', n: 4, winRate: 75, expectancyR: 0.6, totalR: 2.4, status: 'on' }],
          recent: [
            { coin: 'BTC', side: 'long', strategy: 'trend', status: 'closed', reason: 'tp', R: 1.8, exitAt: now - 50 * MIN },
            { coin: 'ETH', side: 'short', strategy: 'trend', status: 'closed', reason: 'sl', R: -1, exitAt: now - 70 * MIN },
          ],
          open: [{ coin: 'SOL', side: 'long', strategy: 'trend', status: 'open', entry: 150, stop: 146, target: 158, createdAt: now - 20 * MIN }],
          equity: [{ t: now - 300 * MIN, v: 1.8 }, { t: now - 200 * MIN, v: 0.8 }, { t: now - 100 * MIN, v: 2.4 }],
        },
        spot: {
          stats: { n: 3, open: 1, wins: 2, winRate: 66.7, avgPct: 21, medianPct: 15, bestPct: 82, worstPct: -36, hit2x: 1,
            byKind: { launch: { n: 2, open: 1, wins: 1, winRate: 50, avgPct: 23, hit2x: 1 }, meme: { n: 1, open: 0, wins: 1, winRate: 100, avgPct: 15, hit2x: 0 } } },
          open: [{ id: `launch:${M.young}:${now}`, kind: 'launch', mint: M.young, symbol: 'YOUNG', entry: 0.00002, at: now - 8 * MIN, last: 0.000026, stop: 0.000013, half: false, status: 'open' }],
          closed: [closedSpot(1, 82, true, 'trail'), closedSpot(2, 15, false, 'time'), closedSpot(3, -36, false, 'stop')],
          equity: [{ t: now - 33 * MIN, v: -36 }, { t: now - 32 * MIN, v: -21 }, { t: now - 31 * MIN, v: 61 }],
        },
      },
      learn: { ready: false, labelled: 1240, graduated: 11, weighted: 1100, baseRatePct: 0.89, pending: 310, needN: 3000, needPos: 30,
        best: [{ feature: 'links', value: '3', label: 'روابط: 3', lift: 2.4, n: 260 }], worst: [{ feature: 'dev', value: '20+', label: 'حصة المطوّر: 20%+', lift: 0.3, n: 180 }] },
      trends: {
        warm: true, ticks: 40, updatedAt: now - 4 * MIN,
        feeds: { 'gtrends-us': { ok: 40, fail: 0, items: 20, at: now - 4 * MIN, error: '', pausedUntil: 0 }, 'reddit-popular': { ok: 3, fail: 4, items: 0, at: now - 60 * MIN, error: 'HTTP 429', pausedUntil: now + 30 * MIN } },
        hot: [
          { term: 'mock kitty', heat: 9.5, rise: 6, sources: ['gtrends', 'gnews', 'reddit'], fresh: true, first: now - 50 * MIN, crypto: false, sample: { title: 'Mock Kitty wins the internet', url: 'https://news.example/kitty' } },
          { term: 'moon rover', heat: 4, rise: 3, sources: ['gnews', 'hn'], fresh: true, first: now - 90 * MIN, crypto: false, sample: { title: 'Moon rover lands', url: '' } },
          { term: 'mockcoin', heat: 3, rise: 2, sources: ['coingecko'], fresh: false, first: now - 900 * MIN, crypto: true, sample: null },
        ],
        prelaunch: [
          { term: 'moon rover', heat: 4, sources: ['gnews', 'hn'], whyAr: 'أخبار جوجل + Hacker News', fresh: true, first: now - 90 * MIN, sample: { title: 'Moon rover lands', url: 'https://news.example/rover' }, launches: 0, exists: [] },
          { term: 'mock kitty', heat: 9.5, sources: ['gtrends', 'gnews', 'reddit'], whyAr: 'ترند جوجل + أخبار جوجل + ريديت', fresh: true, first: now - 50 * MIN, sample: null, launches: 2, exists: null },
        ],
        alerts: [{ at: now - 20 * MIN, mint: LAUNCHES[0].mint, symbol: LAUNCHES[0].symbol, name: LAUNCHES[0].name, term: 'mock kitty', sourceAr: 'ترند جوجل', rank: 1 }],
      },
      launches: [],
      sources: {},
    };
  }

  function route(u, body, now) {
    const h = u.hostname;
    const p = u.pathname;
    if (h.endsWith('.up.railway.app') && p === '/api/v1/snapshot') return watcherSnapshot(now);
    if (h === 'api.hyperliquid.xyz') return hl(body, now);
    if (h === 'api.dexscreener.com') {
      const boost = (mint, chain = 'solana', amount = 100) => ({ url: 'x', chainId: chain, tokenAddress: mint, icon: 'abc', totalAmount: amount, amount: 10, description: 'd', links: [] });
      if (p === '/token-boosts/latest/v1') return [boost(M.pass), boost(M.pass), boost('0xabc', 'bsc'), boost(M.rug), boost(M.wash), boost(M.young)];
      if (p === '/token-boosts/top/v1') return [boost(M.moon, 'solana', 500), boost('0xdef', 'base')];
      if (p === '/token-profiles/latest/v1') return [boost(M.nosoc), boost(M.wash)];
      if (p === '/community-takeovers/latest/v1') return [{ chainId: 'solana', tokenAddress: M.pass }];
      if (p === '/metas/trending/v1') return [{ name: 'AI', slug: 'ai', marketCap: 1e8, volume: 5e6, tokenCount: 30, marketCapChange: { h24: 12 } }];
      if (p.startsWith('/tokens/v1/solana/')) {
        const want = p.split('/').pop().split(',');
        return [...pairs(now).filter((x) => want.includes(x.baseToken.address)), ...want.filter((m) => LAUNCH[m]).map((m) => launchPair(LAUNCH[m], now))];
      }
      if (p === '/latest/dex/search') return { pairs: pairs(now) };
    }
    if (h === 'api.geckoterminal.com') {
      const pool = (mint, sym) => ({ id: `solana_${PAIR(sym)}`, attributes: { address: PAIR(sym), name: `${sym} / SOL` }, relationships: { base_token: { data: { id: `solana_${mint}` } } } });
      if (p.endsWith('/trending_pools')) return { data: [pool(M.pass, 'GMPASS'), pool(M.moon, 'MOON')] };
      if (p.endsWith('/new_pools')) return { data: [pool(M.young, 'YOUNG')] };
      if (p.includes('/pools/multi/')) {
        // How many different wallets traded: the washed coin's few buyers trade many times.
        const want = p.split('/').pop().split(',');
        return { data: pairs(now).filter((x) => want.includes(x.pairAddress)).map((x) => {
          const { buys, sells } = x.txns.h1;
          const wash = x.baseToken.address === M.wash;
          return { id: `solana_${x.pairAddress}`, type: 'pool', attributes: {
            address: x.pairAddress, reserve_in_usd: String(x.liquidity?.usd ?? 20000), locked_liquidity_percentage: null, pool_created_at: new Date(x.pairCreatedAt).toISOString(),
            transactions: { h1: { buys, sells, buyers: Math.round(buys * (wash ? 0.12 : 0.66)), sellers: Math.round(sells * (wash ? 0.14 : 0.6)) } },
          } };
        }) };
      }
      if (p.includes('/ohlcv/')) return { data: { attributes: { ohlcv_list: memeCandles(now) } } };
    }
    if (h === 'api.rugcheck.xyz') {
      const m = p.match(/^\/v1\/tokens\/([^/]+)\/report/);
      if (m) return rug(m[1]);
    }
    if (h === 'lite-api.jup.ag' || h === 'api.jup.ag') {
      const want = (u.searchParams.get('query') || '').split(',');
      const wash = (id) => id === M.wash;
      return want.filter(Boolean).map((id) => ({
        id, organicScore: wash(id) ? 8 : 74, organicScoreLabel: wash(id) ? 'low' : 'high', holderCount: 640,
        audit: { mintAuthorityDisabled: id !== M.rug, freezeAuthorityDisabled: true, topHoldersPercentage: 18, devBalancePercentage: 3, isSus: false },
        stats1h: { buyVolume: 24000, sellVolume: 16000, buyOrganicVolume: wash(id) ? 900 : 9000, sellOrganicVolume: wash(id) ? 600 : 6000, holderChange: wash(id) ? -1 : 3.2, liquidityChange: 2.5, numTraders: 300 },
      }));
    }
    if (h === 'api.alternative.me') return { data: [{ value: '62', value_classification: 'Greed', timestamp: String(Math.floor(now / 1000)) }] };
    // World trend feeds read by the server: one invented story everywhere.
    if (h === 'trends.google.com') {
      return `<rss xmlns:ht="https://trends.google.com/trending/rss"><channel><item><title>mock kitty</title><ht:approx_traffic>100K+</ht:approx_traffic>`
        + `<ht:news_item><ht:news_item_title>Mock Kitty cafe goes viral</ht:news_item_title><ht:news_item_url>https://news.mock/kitty</ht:news_item_url></ht:news_item></item></channel></rss>`;
    }
    if (h === 'news.google.com') {
      return `<rss><channel><item><title>Mock Kitty cafe goes viral - Mock Times</title><link>https://news.google.com/rss/articles/1</link><source url="https://mock.times">Mock Times</source></item>`
        + `<item><title>Senate passes budget - Mock Post</title><link>https://news.google.com/rss/articles/2</link><source url="https://mock.post">Mock Post</source></item></channel></rss>`;
    }
    if (h === 'www.reddit.com') return { data: { children: [{ data: { title: 'Mock Kitty is everywhere today', permalink: '/r/popular/1', ups: 5400, created_utc: Math.floor(now / 1000) } }] } };
    if (h === 'hn.algolia.com') return { hits: [{ title: 'Mock Kitty and the attention economy', objectID: '1', points: 120, created_at_i: Math.floor(now / 1000) }] };
    if (h === 'en.wikipedia.org') return { mostread: { articles: [{ titles: { normalized: 'Mock Kitty' }, views: 250000, content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/Mock_Kitty' } } }] } };
    if (h === 'api.coingecko.com' && p === '/api/v3/search/trending') return { coins: [{ item: { id: 'mockcoin', name: 'Mockcoin', symbol: 'MOCK' } }] };
    if (h === 'api.coingecko.com') return { data: { total_market_cap: { usd: 3.2e12 }, market_cap_change_percentage_24h_usd: -1.4, market_cap_percentage: { btc: 57.1 } } };
    if (h === 'trench.bot') return { total_bundles: 3, total_holding_percentage: 4.1, creator_analysis: { holding_percentage: 3, history: { total_coins_created: 2, rug_count: 0 } } };
    if (h === 'ipfs.mock') {
      const x = LAUNCH_BY_KEY[p.split('/').pop()];
      return x ? { name: x.name, symbol: x.symbol, image: 'https://ipfs.mock/img.png', ...x.meta } : undefined;
    }
    if (body && body.jsonrpc && body.params?.[1]?.mint && LAUNCH[body.params[1].mint] && body.method === 'getTokenAccountsByOwner') {
      const x = LAUNCH[body.params[1].mint];
      const amt = x.sold ? 0 : x.devBuy;
      return { jsonrpc: '2.0', id: body.id, result: { value: amt ? [{ account: { data: { parsed: { info: { mint: x.mint, owner: body.params[0], tokenAmount: tokenBal(x.mint, body.params[0], amt).uiTokenAmount } } } } }] : [] } };
    }
    if (body && body.jsonrpc) {
      const r = rpc(body);
      if (r !== undefined) return r;
      if (body.method === 'getBalance') return { jsonrpc: '2.0', id: 1, result: { value: 1.5e9 } };
      if (body.method === 'getTokenAccountsByOwner') return { jsonrpc: '2.0', id: 1, result: { value: body.params[1].programId === SPL ? [{ account: { data: { parsed: { info: { mint: M.pass, tokenAmount: { uiAmount: 12345 } } } } } }] : [] } };
    }
    return undefined;
  }

  root.MOCK_MINTS = M;
  root.MOCK_LAUNCHES = LAUNCHES;
  root.MOCK_WALLET = WALLET;
  root.MockWebSocket = MockWebSocket;
  root.createMockFetch = function createMockFetch({ failHosts = [], now = () => Date.now() } = {}) {
    return async function mockFetch(url, init = {}) {
      const u = new URL(typeof url === 'string' ? url : url.url);
      if (failHosts.includes(u.hostname)) throw new TypeError('Failed to fetch');
      const body = init.body ? JSON.parse(init.body) : null;
      const data = route(u, body, now());
      if (data === undefined) return new Response('not found', { status: 404 });
      if (typeof data === 'string') return new Response(data, { status: 200, headers: { 'Content-Type': 'application/rss+xml' } });
      return new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
  };
}(typeof globalThis !== 'undefined' ? globalThis : window));
