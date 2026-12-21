// The server's hunter: what runs between scans and keeps going while the
// phone is off. Every minute it teaches the launch learner, opens and walks
// paper trades on the launches and memes it would pick, and re-ranks every
// trade on one scale; every ten minutes it reads the world's trend feeds and
// flags the first coins named after a story that is suddenly everywhere. The
// app and the Telegram commands read its snapshot. It never trades.
import { join } from 'node:path';
import { pairsFor, searchPairs, trendingMetas } from '../docs/js/data/solana.js';
import { fetchJSON, fetchText, health as sourceHealth } from '../docs/js/data/http.js';
import { createLearner, launchFeatures, LEARN } from '../docs/js/engines/launchLearn.js';
import * as N from '../docs/js/engines/narratives.js';
import { openSpot, stepSpot, spotStats, spotEquity } from '../docs/js/engines/spotPaper.js';
import { buildPicks, comparePicks, launchPick, PICK_STRONG } from '../docs/js/engines/picks.js';
import { strategyBoard } from '../docs/js/engines/scoreboard.js';
import { statsR } from '../docs/js/ta/backtest.js';
import { strategyById } from '../docs/js/ta/strategies.js';
import { ACTIVE } from '../docs/js/engines/paper.js';
import * as f from '../docs/js/ui/format.js';
import { readJson, writeJson } from './store.mjs';

const MIN = 60_000;
const HOUR = 3600_000;
const DISCLAIMER = 'هذه معلومات تعليمية، وليست نصيحة مالية.';
const UA = { 'User-Agent': 'MonerSolanaHunter/1.0 (personal trend watcher; https://github.com/premiumshineclean-cyber/Moner-Solana-hunter)' };

const wikiUrl = (now) => {
  const d = new Date(now - 86_400_000);
  const p2 = (n) => String(n).padStart(2, '0');
  return `https://en.wikipedia.org/api/rest_v1/feed/featured/${d.getUTCFullYear()}/${p2(d.getUTCMonth() + 1)}/${p2(d.getUTCDate())}`;
};

// Public feeds only: X (Twitter) has no free reading API, and this hunter does
// not scrape sites that forbid it.
export const FEEDS = [
  { id: 'gtrends-us', url: 'https://trends.google.com/trending/rss?geo=US', text: true, parse: N.itemsFromGoogleTrends },
  { id: 'gtrends-gb', url: 'https://trends.google.com/trending/rss?geo=GB', text: true, parse: N.itemsFromGoogleTrends },
  { id: 'gnews-top', url: 'https://news.google.com/rss?hl=en-US&gl=US&ceid=US:en', text: true, parse: N.itemsFromGoogleNews },
  { id: 'gnews-world', url: 'https://news.google.com/rss/headlines/section/topic/WORLD?hl=en-US&gl=US&ceid=US:en', text: true, parse: N.itemsFromGoogleNews },
  { id: 'gnews-tech', url: 'https://news.google.com/rss/headlines/section/topic/TECHNOLOGY?hl=en-US&gl=US&ceid=US:en', text: true, parse: N.itemsFromGoogleNews },
  { id: 'reddit-popular', url: 'https://www.reddit.com/r/popular/hot.json?limit=50&raw_json=1', limiter: 'reddit', parse: N.itemsFromReddit },
  { id: 'reddit-crypto', url: 'https://www.reddit.com/r/CryptoCurrency/hot.json?limit=30&raw_json=1', limiter: 'reddit', parse: N.itemsFromReddit },
  { id: 'reddit-memecoins', url: 'https://www.reddit.com/r/memecoins/hot.json?limit=30&raw_json=1', limiter: 'reddit', parse: N.itemsFromReddit },
  { id: 'hn', url: 'https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=30', parse: N.itemsFromHN },
  { id: 'wiki', url: wikiUrl, parse: N.itemsFromWiki },
  { id: 'coingecko', url: 'https://api.coingecko.com/api/v3/search/trending', limiter: 'coingecko', parse: N.itemsFromCoinGecko },
  { id: 'dexmetas', fn: () => trendingMetas(), parse: N.itemsFromDexMetas },
];

export const HUNT = {
  launchMinPick: 50,   // a launch is paper-bought from this pick score
  maxOpenLaunch: 40,
  maxOpenMeme: 20,
  reopenMs: 72 * HOUR,
  keepClosed: 300,
  learnAgeMs: 30 * MIN,
  recentMs: 6 * HOUR,
  keepRecent: 8000,
  existsMs: 30 * MIN,
};

const slimPlan = (p) => p && {
  side: p.side, entry: p.entry, limitEntry: p.limitEntry, stop: p.stop, stopPct: p.stopPct, target: p.target, targets: p.targets,
  rrNet: p.rrNet, maxLeverage: p.maxLeverage, safeLeverage: p.safeLeverage, leverage: p.leverage, liq: p.liq, liqPct: p.liqPct,
  size: p.size && { qty: p.size.qty, notional: p.size.notional, margin: p.size.margin, riskUsd: p.size.riskUsd },
  fundingApr: p.fundingApr,
};

const slimMemePlan = (p) => p && { stage: p.stage, stageText: p.stageText, entry: p.entry, stop: p.stop, slPct: p.slPct, zone: p.zone, ladder: p.ladder };

function slimPick(p) {
  const base = { id: p.id, kind: p.kind, title: p.title, score: p.score, parts: p.parts, href: p.href };
  if (p.kind === 'perp') {
    const st = (s) => s && { n: s.n, winRate: s.winRate, expectancyR: s.expectancyR, profitFactor: Number.isFinite(s.profitFactor) ? s.profitFactor : null };
    return { ...base, side: p.side, strategy: p.strategy, strategyName: strategyById(p.strategy)?.name || p.strategy, quality: p.quality, plan: slimPlan(p.plan), lev: p.lev, evidence: { all: st(p.evidence?.all), oos: st(p.evidence?.oos) } };
  }
  if (p.kind === 'launch') return { ...base, mint: p.mint, trend: p.trend && { term: p.trend.term, boost: p.trend.boost, sourceAr: p.trend.sourceAr }, learned: p.learned };
  return { ...base, mint: p.mint, plan: slimMemePlan(p.plan) };
}

export function createHunter({ radar = null, dir = null, persistent = false, now = () => Date.now(), send = () => {}, settings = {}, feeds = FEEDS, version = '', log = console } = {}) {
  const file = (name) => (dir ? join(dir, name) : null);
  const load = (name, fb) => (dir ? readJson(file(name), fb) : fb);
  const learner = createLearner(load('learn.json', null));
  let trends = load('trends.json', null) || N.emptyTrends();
  const spot = load('spot.json', null) || { trades: [] };
  let recent = (load('recent-launches.json', []) || []).filter((k) => now() - k.at <= HUNT.recentMs);
  const startedAt = now();
  const feedStatus = {};
  const trendAlerts = [];
  const alertedTerms = new Map();
  const existsCache = new Map();
  let hot = trends.ticks ? N.hotTerms(trends, now(), { limit: 40 }) : [];
  // Launches are matched against every hot word and phrase, not only the ones shown.
  let hotAll = trends.ticks ? N.hotTerms(trends, now(), { limit: 200, dedupe: false }) : [];
  let pre = [];
  let lastScan = null;
  let picks = { at: 0, list: [], compare: [], counts: {} };
  let lastLearnSave = 0;
  let ticking = false;
  let newsBusy = false;

  const save = (name, value) => {
    if (!dir) return;
    try { writeJson(file(name), value); } catch (e) { log.warn(`hunter: could not save ${name}: ${e.message}`); }
  };

  // --- launches -------------------------------------------------------------------

  function trendAlert(l, m) {
    const head = m.sample?.title ? `الخبر: ${m.sample.title}` : '';
    return {
      mint: l.mint,
      kind: 'trend',
      title: `🌍 عملة جديدة على ترند عالمي «${m.term}»: ${l.symbol || l.name}`,
      body: [
        `${l.name} — من أول ${m.rank === 1 ? 'عملة' : `${m.rank} عملات`} على هالترند.`,
        `الترند من: ${m.sourceAr}.`,
        head,
        '⚠️ لسا ما انفحصت: افتحها وشوف الفحص الأمني قبل أي شراء. أغلب الإطلاقات بتروح للصفر.',
      ].filter(Boolean).join('\n'),
    };
  }

  function onLaunch(l) {
    const t = now();
    if (hotAll.length) {
      const m = N.matchLaunch(l, hotAll, recent, t);
      if (m && m.boost > 0) {
        l.trend = { term: m.term, boost: m.boost, sourceAr: m.sourceAr, sample: m.sample, rank: m.rank };
        const n = alertedTerms.get(m.term) || 0;
        if (N.warm(trends) && m.boost >= 5 && m.rank <= N.TREND.firstLaunches && n < N.TREND.firstLaunches) {
          alertedTerms.set(m.term, n + 1);
          const a = trendAlert(l, m);
          trendAlerts.unshift({ at: t, mint: l.mint, symbol: l.symbol, name: l.name, term: m.term, sourceAr: m.sourceAr, rank: m.rank });
          if (trendAlerts.length > 30) trendAlerts.length = 30;
          try { send(a); } catch { /* the sender logs */ }
        }
      }
    }
    recent.push(N.launchKey(l, t));
    if (recent.length > HUNT.keepRecent) recent = recent.slice(-HUNT.keepRecent);
  }

  function onMigrate(l) {
    learner.graduate(l.mint);
  }

  function teach(t) {
    if (!radar) return;
    for (const l of radar.list('all')) {
      learner.register(l, t);
      const age = t - (l.createdAt || t);
      if (l.seen !== 'created' || age < LEARN.minAgeMs || age > HUNT.learnAgeMs) continue;
      const adj = learner.adjust(launchFeatures(l));
      const prev = l.learned?.delta || 0;
      if (adj.delta !== prev) {
        l.learned = adj.delta ? { delta: adj.delta, text: adj.text } : null;
        radar.rescore(l.mint);
      }
    }
    learner.expire(t);
  }

  // --- spot paper trades -----------------------------------------------------------

  function recentlyOpened(t) {
    return new Set(spot.trades.filter((x) => x.status === 'open' || t - x.at < HUNT.reopenMs).map((x) => x.mint));
  }

  function openTrades(t) {
    const taken = recentlyOpened(t);
    const openOf = (kind) => spot.trades.filter((x) => x.status === 'open' && x.kind === kind).length;
    if (radar) {
      for (const l of radar.list('promising')) {
        if (openOf('launch') >= HUNT.maxOpenLaunch) break;
        if (taken.has(l.mint)) continue;
        const p = launchPick(l, t);
        const px = l.market?.priceUsd;
        if (!p || p.score < HUNT.launchMinPick || !(px > 0)) continue;
        const why = (l.flags || []).filter((x) => x.level === 'good').slice(0, 2).map((x) => x.text).join('، ');
        const tr = openSpot({ kind: 'launch', mint: l.mint, symbol: l.symbol, name: l.name, price: px, at: t, reason: why, score: p.score });
        if (tr) { spot.trades.push(tr); taken.add(l.mint); }
      }
    }
    for (const m of lastScan?.memes?.rows || []) {
      if (openOf('meme') >= HUNT.maxOpenMeme) break;
      const lvl = m.screen?.level;
      if ((lvl !== 'passed' && lvl !== 'caution') || m.plan?.stage !== 'zone' || taken.has(m.mint)) continue;
      const tr = openSpot({ kind: 'meme', mint: m.mint, symbol: m.symbol, name: m.name, price: m.priceUsd, at: t, stopPct: m.plan?.slPct, reason: m.plan?.stageText || '', score: m.score });
      if (tr) { spot.trades.push(tr); taken.add(m.mint); }
    }
  }

  async function walkTrades(t) {
    const open = spot.trades.filter((x) => x.status === 'open');
    if (!open.length) return;
    let prices = new Map();
    try { prices = await pairsFor([...new Set(open.map((x) => x.mint))]); } catch (e) { log.warn(`hunter: prices failed: ${e.message}`); }
    spot.trades = spot.trades.map((x) => (x.status === 'open' ? stepSpot(x, Number(prices.get(x.mint)?.priceUsd), t) : x));
    const closed = spot.trades.filter((x) => x.status === 'closed').sort((a, b) => a.exitAt - b.exitAt);
    if (closed.length > HUNT.keepClosed) {
      const drop = new Set(closed.slice(0, closed.length - HUNT.keepClosed).map((x) => x.id));
      spot.trades = spot.trades.filter((x) => !drop.has(x.id));
    }
  }

  // --- picks -----------------------------------------------------------------------

  function perpBoard() {
    const ledger = lastScan?.state?.ledger || [];
    return strategyBoard({ paper: ledger });
  }

  function rank(t) {
    const board = perpBoard();
    const paperByStrategy = Object.fromEntries(board.map((b) => [b.id, { n: b.live.n, expectancyR: b.live.expectancyR }]));
    const r = buildPicks({
      perps: lastScan?.perps?.results || [],
      launches: radar ? radar.list('all') : [],
      memes: lastScan?.memes?.rows || [],
      now: t,
      paperByStrategy,
      settings,
    });
    picks = { at: t, list: r.picks.slice(0, 15), compare: r.picks.length > 1 ? comparePicks(r.picks[0], r.picks[1]) : [], counts: r.counts };
  }

  function onScan(result) {
    if (!result) return;
    lastScan = { at: now(), perps: result.perps || lastScan?.perps || null, memes: result.memes || lastScan?.memes || null, state: result.state || lastScan?.state || null };
    rank(now());
  }

  // --- world trends ------------------------------------------------------------------

  async function readFeed(fd, t) {
    const st = (feedStatus[fd.id] ||= { ok: 0, fail: 0, fails: 0, items: 0, at: 0, error: '', pausedUntil: 0 });
    if (st.pausedUntil > t) return [];
    try {
      const raw = fd.fn
        ? await fd.fn()
        : await (fd.text ? fetchText : fetchJSON)(typeof fd.url === 'function' ? fd.url(t) : fd.url, { source: `feed:${fd.id}`, limiter: fd.limiter || 'news', headers: UA, timeoutMs: 15000, retries: 1 });
      const items = fd.parse(raw, t);
      Object.assign(st, { ok: st.ok + 1, fails: 0, items: items.length, at: t, error: '', pausedUntil: 0 });
      return items;
    } catch (e) {
      st.fail += 1;
      st.fails += 1;
      st.error = String(e.message || 'error').slice(0, 120);
      // A failing feed rests 10 min, then 20, 40… up to 2 h, so a blocked one
      // does not slow the others or hammer its host.
      st.pausedUntil = t + Math.min(2 * HOUR, 10 * MIN * 2 ** (st.fails - 1));
      return [];
    }
  }

  async function existing(term, t) {
    const hit = existsCache.get(term);
    if (hit && t - hit.at < HUNT.existsMs) return hit.list;
    let list = [];
    try {
      const pairs = await searchPairs(term);
      const h = { term, key: term.replace(/ /g, '') };
      list = pairs
        .filter((p) => N.nameMatch(N.launchKey({ name: p.baseToken?.name, symbol: p.baseToken?.symbol }, t), h))
        .slice(0, 3)
        .map((p) => ({ symbol: String(p.baseToken?.symbol || '').slice(0, 20), name: String(p.baseToken?.name || '').slice(0, 60), mint: p.baseToken?.address, url: typeof p.url === 'string' && p.url.startsWith('https://') ? p.url : '', ageH: p.pairCreatedAt ? (t - p.pairCreatedAt) / HOUR : null, mcap: Number(p.marketCap ?? p.fdv) || null }));
    } catch { /* unknown stays empty */ }
    existsCache.set(term, { at: t, list });
    return list;
  }

  async function newsTick() {
    if (newsBusy) return;
    newsBusy = true;
    try {
      const t = now();
      const items = [];
      for (const fd of feeds) items.push(...await readFeed(fd, t));
      if (!items.length) return;
      trends = N.updateTrends(trends, items, t);
      hot = N.hotTerms(trends, t, { limit: 40 });
      hotAll = N.hotTerms(trends, t, { limit: 200, dedupe: false });
      recent = recent.filter((k) => t - k.at <= HUNT.recentMs);
      // "No coin yet" means something only once the usual level of each word is known.
      pre = N.warm(trends) ? N.prelaunch(hot, recent, t).slice(0, 20) : [];
      for (const p of pre.filter((x) => x.launches === 0).slice(0, 6)) p.exists = await existing(p.term, t);
      for (const [term] of alertedTerms) if (!hot.some((h) => h.term === term)) alertedTerms.delete(term);
      save('trends.json', trends);
      save('recent-launches.json', recent);
    } finally {
      newsBusy = false;
    }
  }

  // --- the minute tick -----------------------------------------------------------------

  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      const t = now();
      try { teach(t); } catch (e) { log.warn(`hunter: learning failed: ${e.message}`); }
      openTrades(t);
      await walkTrades(t);
      rank(t);
      recent = recent.filter((k) => t - k.at <= HUNT.recentMs);
      pre = pre.map((p) => ({ ...p, launches: N.countLaunches(p, recent, t) }));
      save('spot.json', spot);
      if (t - lastLearnSave >= 5 * MIN) {
        save('learn.json', learner.toJSON());
        lastLearnSave = t;
      }
    } finally {
      ticking = false;
    }
  }

  // --- what the app and the bot read ------------------------------------------------------

  function perpPaper() {
    const ledger = lastScan?.state?.ledger || [];
    const tracked = lastScan?.state?.tracked || [];
    const closed = ledger.filter((x) => x.status === 'closed' && Number.isFinite(x.R));
    const all = statsR(closed.map((x) => x.R));
    return {
      stats: { n: all.n, wins: all.wins, winRate: all.winRate, expectancyR: all.expectancyR, totalR: all.totalR, maxDrawdownR: all.maxDrawdownR },
      board: perpBoard().map((b) => ({ id: b.id, name: b.name, n: b.live.n, winRate: b.live.winRate, expectancyR: b.live.expectancyR, totalR: b.live.totalR, status: b.status })),
      recent: ledger.slice(-40).reverse().map((x) => ({ coin: x.coin, side: x.side, strategy: x.strategy, status: x.status, reason: x.reason, R: x.R, exitAt: x.exitAt })),
      open: tracked.filter((x) => ACTIVE.has(x.status)).slice(-30).map((x) => ({ coin: x.coin, side: x.side, strategy: x.strategy, status: x.status, entry: x.entry, stop: x.curStop ?? x.stop, target: x.target, createdAt: x.createdAt })),
      equity: (() => { let s = 0; return closed.map((x) => { s += x.R; return { t: x.exitAt, v: s }; }); })(),
    };
  }

  function spotPaper() {
    const trades = spot.trades;
    const slim = (x) => ({ id: x.id, kind: x.kind, mint: x.mint, symbol: x.symbol, entry: x.entry, at: x.at, last: x.last, stop: x.stop, half: x.half, status: x.status, exitPx: x.exitPx, exitAt: x.exitAt, exitReason: x.exitReason, pnlPct: x.pnlPct, reason: x.reason, score: x.score });
    return {
      stats: spotStats(trades),
      open: trades.filter((x) => x.status === 'open').sort((a, b) => b.at - a.at).slice(0, 40).map(slim),
      closed: trades.filter((x) => x.status === 'closed').sort((a, b) => b.exitAt - a.exitAt).slice(0, 60).map(slim),
      equity: spotEquity(trades),
    };
  }

  function health() {
    const t = now();
    const st = radar?.status();
    return {
      ok: true,
      at: t,
      upMin: Math.round((t - startedAt) / MIN),
      version,
      persistent,
      radar: st ? { state: st.state, created: st.counts.create, hour: radar.hourCount() } : null,
      lastScanAt: lastScan?.at || null,
      trends: { ticks: trends.ticks, updatedAt: trends.updatedAt, hot: hot.length },
    };
  }

  function snapshot() {
    const t = now();
    const st = radar?.status();
    return {
      v: 1,
      at: t,
      server: { startedAt, version, persistent },
      radar: st ? { state: st.state, counts: st.counts, early: st.early, hour: radar.hourCount(), lastAt: st.lastAt } : null,
      scans: lastScan ? {
        at: lastScan.at,
        perpsAt: lastScan.perps?.at || null,
        memesAt: lastScan.memes?.at || null,
        universe: lastScan.perps?.universe || null,
        perps: lastScan.perps?.results?.length || 0,
        memes: lastScan.memes?.rows?.length || 0,
      } : null,
      picks: { at: picks.at, list: picks.list.map(slimPick), compare: picks.compare, counts: picks.counts },
      paper: { perps: perpPaper(), spot: spotPaper() },
      learn: learner.summary(),
      trends: {
        warm: N.warm(trends),
        ticks: trends.ticks,
        updatedAt: trends.updatedAt,
        feeds: Object.fromEntries(Object.entries(feedStatus).map(([k, v]) => [k, { ok: v.ok, fail: v.fail, items: v.items, at: v.at, error: v.error, pausedUntil: v.pausedUntil }])),
        hot: hot.slice(0, 30).map((h) => ({ term: h.term, heat: h.heat, rise: h.rise, sources: h.sources, fresh: h.fresh, first: h.first, crypto: h.crypto, sample: h.sample })),
        prelaunch: pre.map((p) => ({ term: p.term, heat: p.heat, sources: p.sources, whyAr: p.whyAr, fresh: p.fresh, first: p.first, sample: p.sample, launches: p.launches, exists: p.exists || null })),
        alerts: trendAlerts.slice(0, 20),
      },
      launches: radar ? radar.list('promising').slice(0, 12).map((l) => ({
        mint: l.mint, symbol: l.symbol, name: l.name, score: l.score, verdict: l.verdict, stage: l.stage, createdAt: l.createdAt,
        priceUsd: l.market?.priceUsd ?? null, mcap: l.market?.mcapUsd ?? null, trend: l.trend ? { term: l.trend.term, boost: l.trend.boost } : null, learned: l.learned || null,
      })) : [],
      sources: Object.fromEntries(Object.entries(sourceHealth).filter(([k]) => k.startsWith('feed:')).map(([k, v]) => [k, { ok: v.ok, fail: v.fail, lastError: v.lastError }])),
    };
  }

  // --- Telegram command replies ---------------------------------------------------------

  function topText(n = 3) {
    if (!picks.list.length) return ['ما في صفقة بتستاهل هلق: لا إشارة رافعة مجرّبة ولا إطلاق نظيف ولا ميم بمنطقة الدخول.', 'الانتظار كمان قرار.', DISCLAIMER].join('\n');
    const best = picks.list[0];
    const out = best.score >= PICK_STRONG
      ? ['🎯 أقوى الصفقات هلق:']
      : [`⚠️ ولا صفقة قوية هلق: أعلى تقييم ${best.score}/100. هدول الأقرب، والانتظار كمان قرار:`];
    for (const [i, p] of picks.list.slice(0, n).entries()) {
      if (p.kind === 'perp') {
        const pl = p.plan;
        const levs = (p.lev?.rows || []).map((r) => `${r.lev}x ${r.status === 'safe' ? '✓' : r.status === 'tight' ? '⚠' : '✗'}`).join(' ');
        out.push(`${i + 1}) ${p.title} ${f.SIDE_AR[p.side]} — ${p.score}/100 (${strategyById(p.strategy)?.name || p.strategy})`);
        out.push(`   ادخل ${f.price(pl.entry)} · وقف ${f.price(pl.stop)} (${pl.stopPct.toFixed(1)}%) · هدف ${f.price(pl.target)}`);
        out.push(`   الرافعة: آمنة لحد ${pl.safeLeverage}x · ${levs}`);
      } else {
        out.push(`${i + 1}) ${p.title} ${p.kind === 'launch' ? 'إطلاق جديد' : 'ميم'} — ${p.score}/100`);
      }
      const top = p.parts.filter((x) => x.pts > 0).sort((a, b) => b.pts - a.pts).slice(0, 2).map((x) => x.label).join('، ');
      if (top) out.push(`   ليش: ${top}`);
    }
    if (picks.compare.length) out.push('', `ليش الأولى أفضل: ${picks.compare.slice(0, 2).join('؛ ')}`);
    out.push('', 'الرافعة: ✓ آمنة · ⚠ ضيّقة · ✗ بتتصفّى قبل الوقف', DISCLAIMER);
    return out.join('\n');
  }

  function paperText() {
    const pp = perpPaper();
    const sp = spotPaper().stats;
    const pct = (x) => (Number.isFinite(x) ? `${Math.round(x)}%` : '—');
    return [
      '📒 الصفقات الوهمية على السيرفر:',
      `الرافعة: ${pp.stats.n} صفقة مسكّرة، ربح ${pct(pp.stats.winRate)}، المجموع ${f.r(pp.stats.totalR || 0)}`,
      `الإطلاقات: ${sp.byKind.launch.n} مسكّرة، ربح ${pct(sp.byKind.launch.winRate)}، وصل 2x ${sp.byKind.launch.hit2x}، متوسط ${f.pct(sp.byKind.launch.avgPct || 0)}`,
      `الميمز: ${sp.byKind.meme.n} مسكّرة، ربح ${pct(sp.byKind.meme.winRate)}، متوسط ${f.pct(sp.byKind.meme.avgPct || 0)}`,
      `مفتوحة هلق: ${pp.open.length} رافعة و${sp.open} سبوت`,
      DISCLAIMER,
    ].join('\n');
  }

  function trendsText() {
    const list = hot.filter((h) => !h.crypto).slice(0, 8);
    if (!list.length) return 'ما في ترند عالمي قوي هلق (أو لسا عم نقرأ الأخبار).';
    const out = ['🌍 الترندات العالمية هلق:'];
    for (const h of list) {
      const n = N.countLaunches(h, recent, now());
      out.push(`• «${h.term}» — ${h.sources.map((s) => N.SRC_AR[s] || s).join('، ')} — ${n ? `${n} عملة انطلقت عليه آخر 6 ساعات` : 'لسا ما في عملة عليه'}`);
    }
    if (!N.warm(trends)) out.push('', 'السيرفر لسا عم يتعلّم المستوى العادي للأخبار (أول ساعتين).');
    out.push(DISCLAIMER);
    return out.join('\n');
  }

  function statusText() {
    const h = health();
    const s = learner.summary();
    const feedsOk = Object.values(feedStatus).filter((x) => x.fails === 0 && x.at).length;
    return [
      '🖥 حالة السيرفر:',
      `شغّال من ${h.upMin} دقيقة${version ? ` (نسخة ${version.slice(0, 7)})` : ''}`,
      h.radar ? `الرادار: ${h.radar.state}، ${h.radar.hour} إطلاق بآخر ساعة` : 'الرادار: مطفي',
      `آخر مسح: ${h.lastScanAt ? f.ago(h.lastScanAt) : 'لسا'}`,
      `مصادر الأخبار الشغّالة: ${feedsOk} من ${feeds.length}`,
      `التعلّم الذاتي: ${s.labelled} إطلاق مصنّف (${s.graduated} تخرّجت)، ${s.ready ? 'شغّال' : `بيشتغل بعد ${s.needN} إطلاق`}`,
      persistent ? 'الذاكرة محفوظة على قرص ثابت ✓' : '⚠️ ما في قرص ثابت: التعلّم بيضيع مع كل نشر جديد',
    ].join('\n');
  }

  return {
    onLaunch,
    onMigrate,
    onScan,
    tick,
    newsTick,
    snapshot,
    health,
    topText,
    paperText,
    trendsText,
    statusText,
    learner,
    save() {
      save('learn.json', learner.toJSON());
      save('spot.json', spot);
      save('trends.json', trends);
      save('recent-launches.json', recent);
    },
  };
}

export function hunterLine(s) {
  const sp = s.paper.spot.stats;
  return `hunter: ${s.picks.list.length} pick(s)${s.picks.list[0] ? `, best ${s.picks.list[0].title} ${s.picks.list[0].score}` : ''}; `
    + `spot paper ${sp.open} open, ${sp.n} closed; learner ${s.learn.labelled} labelled (${s.learn.pending} pending, ready ${s.learn.ready}); `
    + `trends ${s.trends.ticks} tick(s), ${s.trends.hot.length} hot, ${s.trends.alerts.length} alert(s); `
    + `feeds ${Object.entries(s.trends.feeds).map(([k, v]) => `${k}:${v.error ? 'x' : v.items}`).join(' ')}`;
}
