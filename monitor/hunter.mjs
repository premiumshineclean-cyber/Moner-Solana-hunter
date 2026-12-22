// The server's hunter: what runs between scans and keeps going while the
// phone is off. Every minute it teaches the launch learner, opens and walks
// paper trades on the launches and memes it would pick, watches what happened
// to every coin it judged (bought or not) so its weights can follow the
// results, and re-ranks every trade on one scale; every ten minutes it reads
// the world's trend feeds, says which stories have no coin yet and how likely
// one is (checked a day later against what launched), and flags the first coins
// named after a story that is suddenly everywhere. The app and the Telegram
// commands read its snapshot. It never trades.
import { join } from 'node:path';
import { isMint, livePairs, pairsFor, searchPairs, trendingMetas } from '../docs/js/data/solana.js';
import { fetchJSON, fetchText, health as sourceHealth } from '../docs/js/data/http.js';
import { createLearner, launchFeatures, LEARN } from '../docs/js/engines/launchLearn.js';
import * as N from '../docs/js/engines/narratives.js';
import { earlySignals, createForecaster, launchesOn, coinStatus, kindOf, isPlain } from '../docs/js/engines/early.js';
import { openSpot, stepSpot, markSpot, needsMark, maxUp, maxDown, spotStats, spotEquity } from '../docs/js/engines/spotPaper.js';
import { buildPicks, comparePicks, launchPick } from '../docs/js/engines/picks.js';
import { analyzeToken, judgeRows } from '../docs/js/engines/memes.js';
import { createOutcomes } from '../docs/js/engines/outcomes.js';
import { sourceReport } from '../docs/js/engines/quality.js';
import { val, launchedAt } from '../docs/js/engines/facts.js';
import { strategyBoard } from '../docs/js/engines/scoreboard.js';
import { statsR } from '../docs/js/ta/backtest.js';
import { strategyById } from '../docs/js/ta/strategies.js';
import { ACTIVE, paperHorizons } from '../docs/js/engines/paper.js';
import * as f from '../docs/js/ui/format.js';
import { readJson, writeJson } from './store.mjs';
import * as say from './botText.mjs';

const MIN = 60_000;
const HOUR = 3600_000;
const UA = { 'User-Agent': 'MonerSolanaHunter/1.0 (personal trend watcher; https://github.com/premiumshineclean-cyber/Moner-Solana-hunter)' };

const wikiUrl = (now) => {
  const d = new Date(now - 86_400_000);
  const p2 = (n) => String(n).padStart(2, '0');
  return `https://en.wikipedia.org/api/rest_v1/feed/featured/${d.getUTCFullYear()}/${p2(d.getUTCMonth() + 1)}/${p2(d.getUTCDate())}`;
};

// Public feeds only: X (Twitter) has no free reading API, and this hunter does
// not scrape sites that forbid it.
export const FEEDS = [
  ...['US', 'GB', 'CA', 'AU'].map((geo) => ({ id: `gtrends-${geo.toLowerCase()}`, url: `https://trends.google.com/trending/rss?geo=${geo}`, text: true, parse: (x, t) => N.itemsFromGoogleTrends(x, t, geo) })),
  { id: 'bluesky', url: 'https://public.api.bsky.app/xrpc/app.bsky.unspecced.getTrends?limit=25', limiter: 'social', parse: N.itemsFromBluesky },
  { id: 'mastodon', url: 'https://mastodon.social/api/v1/trends/tags?limit=20', limiter: 'social', parse: N.itemsFromMastodon },
  { id: 'kym', url: 'https://knowyourmeme.com/newsfeed.rss', limiter: 'social', text: true, parse: N.itemsFromKym },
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
  entryMove: 0.15,     // a coin without an entry zone may have moved this much since it was judged
  priceEveryMs: 5000,  // open trades are priced this often
  priceWaitMs: 60_000, // and at least this often while the price source fails
  reopenMs: 72 * HOUR,
  keepClosed: 300,
  learnAgeMs: 30 * MIN,
  recentMs: 6 * HOUR,
  keepRecent: 8000,
  existsMs: 30 * MIN,
  watchLaunchMs: [2 * MIN, 30 * MIN], // a launch is judged for the record at this age
  watchPerHour: 12,    // launches watched only to compare with the promising ones
  oldEvery: 5,         // coins watched for over an hour are priced every fifth tick
  earlyPerDay: 5,      // "no coin yet" alerts a day at most
  askMs: 20_000,       // reading a coin's first block when the owner asks about it
};
// Shapes of price a paper trade is not opened on: nothing to learn from buying
// what the plan itself says to wait for.
const NO_ENTRY = new Set(['chasing', 'broken', 'wait']);

const slimPlan = (p) => p && {
  side: p.side, entry: p.entry, limitEntry: p.limitEntry, stop: p.stop, stopPct: p.stopPct, target: p.target, targets: p.targets,
  rrNet: p.rrNet, maxLeverage: p.maxLeverage, safeLeverage: p.safeLeverage, leverage: p.leverage, liq: p.liq, liqPct: p.liqPct,
  size: p.size && { qty: p.size.qty, notional: p.size.notional, margin: p.size.margin, riskUsd: p.size.riskUsd },
  fundingApr: p.fundingApr,
};

const slimMemePlan = (p) => p && { stage: p.stage, stageText: p.stageText, entry: p.entry, stop: p.stop, slPct: p.slPct, stopWhy: p.stopWhy, zone: p.zone, ladder: p.ladder };

// What the judgement says, without what the app can do without.
const slimConfidence = (c) => c && {
  pct: c.pct, level: c.level,
  missing: c.missing.slice(0, 6).map((x) => x.ar),
  stale: c.stale.slice(0, 4).map((x) => x.ar),
  conflicts: c.conflicts.slice(0, 3).map((x) => ({ ar: x.ar, values: x.values })),
  sources: c.sources.map((x) => ({ id: x.id, ar: x.ar, at: x.at, n: x.n })),
};
const slimJudge = (p) => (p.verdict ? {
  verdict: p.verdict,
  confidence: slimConfidence(p.confidence),
  limits: (p.limits || []).slice(0, 3).map((x) => ({ key: x.key, cap: x.cap, text: x.text })),
  risk: p.risk,
  explosive: p.explosive,
  levels: p.levels,
  raw: p.raw,
  odds: p.odds || null,
} : {});

function slimPick(p) {
  const base = { id: p.id, kind: p.kind, title: p.title, score: p.score, parts: p.parts, href: p.href, ...slimJudge(p) };
  if (p.kind === 'perp') {
    const st = (s) => s && { n: s.n, winRate: s.winRate, expectancyR: s.expectancyR, profitFactor: Number.isFinite(s.profitFactor) ? s.profitFactor : null };
    return { ...base, side: p.side, strategy: p.strategy, strategyName: strategyById(p.strategy)?.name || p.strategy, quality: p.quality, plan: slimPlan(p.plan), lev: p.lev, evidence: { all: st(p.evidence?.all), oos: st(p.evidence?.oos) } };
  }
  const trend = p.trend && { term: p.trend.term, boost: p.trend.boost, sourceAr: p.trend.sourceAr };
  if (p.kind === 'launch') return { ...base, mint: p.mint, stage: p.stage, trend, learned: p.learned };
  return { ...base, mint: p.mint, stage: p.stage, trend, plan: slimMemePlan(p.plan) };
}

// A scanned meme for the app's own list: its judgement and the readings the
// phone cannot make itself.
const slimMeme = (r) => ({
  mint: r.mint, symbol: r.symbol, name: r.name, image: typeof r.image === 'string' && r.image.startsWith('https://') ? r.image : null,
  priceUsd: r.priceUsd, mcap: r.mcap, ageMin: r.ageMin, chgH1: r.chg?.h1 ?? null, level: r.screen?.level || null, stage: r.plan?.stage || null,
  score: r.judge?.score ?? null, verdict: r.judge?.verdict?.key || null, confidence: r.judge?.confidence?.pct ?? null,
  explosive: r.judge ? { score: r.judge.explosive.score, level: r.judge.explosive.level } : null,
  bundled: val(r.facts, 'bundled') ?? null,
});

export function createHunter({ radar = null, dir = null, persistent = false, now = () => Date.now(), send = () => {}, settings = {}, feeds = FEEDS, version = '', bundles = null, telegram = () => null, log = console } = {}) {
  const file = (name) => (dir ? join(dir, name) : null);
  const load = (name, fb) => (dir ? readJson(file(name), fb) : fb);
  const learner = createLearner(load('learn.json', null));
  const outcomes = createOutcomes(load('outcomes.json', null));
  const earlySaved = load('early.json', null) || {};
  const forecaster = createForecaster(earlySaved.forecasts || null);
  let earlyAlerted = earlySaved.alerted || []; // [{ term, at }] of the last day
  let early = { list: [], dropped: {}, known: false, at: 0 };
  let ticks = 0;
  let watched = []; // when launches outside the promising ones were taken for comparison
  let trends = load('trends.json', null) || N.emptyTrends();
  const spot = load('spot.json', null) || { trades: [] };
  let recent = (load('recent-launches.json', []) || []).filter((k) => now() - k.at <= HUNT.recentMs);
  const startedAt = now();
  const feedStatus = {};
  const trendAlerts = [];
  const alertedTerms = new Map();
  const existsCache = new Map();
  // Ordinary words are never shown as a trend or matched to a coin's name.
  const shownHot = (t) => N.hotTerms(trends, t, { limit: 80 }).filter((h) => !isPlain(h)).slice(0, 40);
  let hot = trends.ticks ? shownHot(now()) : [];
  // Launches are matched against every hot word and phrase, not only the ones shown.
  const everyHot = (t) => {
    const list = N.hotTerms(trends, t, { limit: 300, dedupe: false }).filter((h) => !isPlain(h)).slice(0, 200);
    for (const h of list) h.grim = kindOf(h.term, [h.sample?.title || '']) === 'tragedy';
    return list;
  };
  let hotAll = trends.ticks ? everyHot(now()) : [];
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

  // A story with no coin yet, strong enough to be told before anyone names a
  // coin after it. Each once a day, a handful a day.
  function alertEarly(t) {
    earlyAlerted = earlyAlerted.filter((x) => t - x.at < 24 * HOUR);
    for (const s of early.list) {
      if (earlyAlerted.length >= HUNT.earlyPerDay) return;
      if (s.level !== 'strong' || s.coins.status !== 'none' || earlyAlerted.some((x) => s.alias.includes(x.term))) continue;
      earlyAlerted.push({ term: s.term, at: t });
      try {
        send({
          kind: 'early',
          path: 'trends',
          title: `🌅 إشارة مبكرة: «${s.name}» ${s.heat.ar} وما إله عملة لسا`,
          body: [
            `احتمال تنطلق عليه عملة: ${s.p.h1}% خلال ساعة، ${s.p.h6}% خلال 6 ساعات، ${s.p.h24}% خلال يوم.`,
            `الثقة بهالتوقع ${s.confidence.ar} (${s.confidence.pct}%)${s.confidence.holds.length ? `: ${s.confidence.holds.join('، ')}` : ''}.`,
            ...s.why.map((w) => `• ${w}`),
            s.sample?.title ? `الخبر: ${s.sample.title}` : '',
            'لا تشتري أي عملة بهالاسم قبل فحصها: أول ما تنطلق بيوصلك تنبيه.',
          ].filter(Boolean).join('\n'),
        });
      } catch { /* the sender logs */ }
    }
  }

  function onLaunch(l) {
    const t = now();
    forecaster.launch(N.launchKey(l, t), t);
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

  const market = () => lastScan?.regime || null;
  const launchCtx = () => ({ regime: market(), weights: outcomes.weights() });

  // Paper trades follow the recommendation; the ones it does not call suitable
  // are taken too when nothing says to wait, marked as tests, so the two can be
  // compared.
  const asTrade = (p) => ({ score: p.score, tier: p.verdict?.key === 'enter' ? 'enter' : 'test', confidence: p.confidence?.pct ?? null, explosive: p.explosive?.level ?? null });

  // What the rules would buy this minute, each with the price it was judged at.
  function toOpen(t) {
    const taken = recentlyOpened(t);
    const room = { launch: HUNT.maxOpenLaunch, meme: HUNT.maxOpenMeme };
    for (const x of spot.trades) if (x.status === 'open') room[x.kind] -= 1;
    const list = [];
    const want = (c) => { list.push(c); taken.add(c.mint); room[c.kind] -= 1; };
    for (const l of radar?.list('promising') || []) {
      if (room.launch <= 0) break;
      if (taken.has(l.mint)) continue;
      const p = launchPick(l, t, launchCtx());
      const px = l.market?.priceUsd;
      if (!p || p.score < HUNT.launchMinPick || NO_ENTRY.has(p.stage) || !(px > 0)) continue;
      const why = (l.flags || []).filter((x) => x.level === 'good').slice(0, 2).map((x) => x.text).join('، ');
      want({ kind: 'launch', mint: l.mint, symbol: l.symbol, name: l.name, price: px, reason: why, ...asTrade(p) });
    }
    for (const m of lastScan?.memes?.rows || []) {
      if (room.meme <= 0) break;
      const lvl = m.screen?.level;
      const red = m.judge?.red?.length > 0;
      if (!['passed', 'caution', 'incomplete'].includes(lvl) || red || m.plan?.stage !== 'zone' || taken.has(m.mint)) continue;
      want({ kind: 'meme', mint: m.mint, symbol: m.symbol, name: m.name, price: m.priceUsd, zone: m.plan?.zone, stopPct: m.plan?.slPct, reason: m.plan?.stageText || '', ...(m.judge ? asTrade(m.judge) : { score: m.score }) });
    }
    return list;
  }

  const usd = (pairs, mint) => Number(pairs.get(mint)?.priceUsd);

  // A trade is opened at the price of this moment, not at the one its coin was
  // judged at minutes ago, and only while that is still where the plan buys.
  async function openTrades(t) {
    const list = toOpen(t);
    if (!list.length) return;
    let pairs;
    try { pairs = await livePairs(list.map((c) => c.mint)); } catch (e) { log.warn(`hunter: nothing opened, no prices: ${e.message}`); return; }
    const at = now();
    for (const { zone, ...c } of list) {
      const px = usd(pairs, c.mint);
      const lo = zone ? zone.lo : c.price * (1 - HUNT.entryMove);
      const hi = zone ? zone.hi : c.price * (1 + HUNT.entryMove);
      const tr = px >= lo && px <= hi ? openSpot({ ...c, price: px, at }) : null;
      if (tr) spot.trades.push(tr);
    }
  }

  // Open trades at prices just read. An exit is logged with how far under its
  // stop it was filled: that is what checking more often is for.
  function stepOpen(pairs, at) {
    let changed = false;
    spot.trades = spot.trades.map((x) => {
      if (x.status !== 'open') return x;
      const n = stepSpot(x, usd(pairs, x.mint), at);
      if (n.status === 'closed') {
        const under = n.exitReason === 'time' ? '' : `, ${(((n.stop - n.exitPx) / n.entry) * 100).toFixed(1)} points under its stop`;
        log.info?.(`hunter: sold ${(n.symbol || n.mint).replace(/\s+/g, ' ')} ${n.pnlPct.toFixed(1)}% (${n.exitReason}${under})`);
      }
      if (n.status !== x.status || n.half !== x.half) changed = true;
      return n;
    });
    return changed;
  }

  // A small coin can lose a third of its price within a minute: a stop looked at
  // once a minute sells far under it, and the record then says nothing true
  // about the rule. After a read that failed the next one waits, longer each
  // time; the minute check goes on meanwhile.
  const quick = { reads: 0, failed: 0, busy: false, wait: 0, from: 0 };
  async function priceTick() {
    const mints = [...new Set(spot.trades.filter((x) => x.status === 'open').map((x) => x.mint))];
    if (!mints.length || quick.busy || now() < quick.from) return;
    quick.busy = true;
    let pairs = null;
    try { pairs = await livePairs(mints); } catch { /* counted below */ } finally { quick.busy = false; }
    if (!pairs) {
      quick.failed += 1;
      quick.wait = Math.min(HUNT.priceWaitMs, 2 * (quick.wait || HUNT.priceEveryMs));
      quick.from = now() + quick.wait;
      return;
    }
    quick.reads += 1;
    quick.wait = 0;
    if (stepOpen(pairs, now())) save('spot.json', spot);
  }

  // One price read for everything followed: open trades, closed ones that still
  // have a horizon to be marked at, and the coins watched for the record.
  async function walkTrades(t) {
    const open = spot.trades.filter((x) => x.status === 'open');
    const marking = spot.trades.filter((x) => x.status === 'closed' && needsMark(x, t));
    const mints = [...new Set([...open, ...marking].map((x) => x.mint).concat(outcomes.wanted(t, ticks % HUNT.oldEvery === 0)))];
    if (!mints.length) return;
    let pairs = new Map();
    try { pairs = await pairsFor(mints); } catch (e) { log.warn(`hunter: prices failed: ${e.message}`); }
    stepOpen(pairs, t);
    spot.trades = spot.trades.map((x) => (x.status === 'closed' && needsMark(x, t) ? markSpot(x, usd(pairs, x.mint), t) : x));
    outcomes.step(new Map(mints.map((m) => [m, usd(pairs, m)])), t);
    const closed = spot.trades.filter((x) => x.status === 'closed').sort((a, b) => a.exitAt - b.exitAt);
    if (closed.length > HUNT.keepClosed) {
      const drop = new Set(closed.slice(0, closed.length - HUNT.keepClosed).map((x) => x.id));
      spot.trades = spot.trades.filter((x) => !drop.has(x.id));
    }
  }

  // --- what happened afterwards --------------------------------------------------------

  const toWatch = (kind, x, p, price, t) => outcomes.observe({
    kind, mint: x.mint, symbol: x.symbol, price, at: t, score: p.score, confidence: p.confidence?.pct ?? null, verdict: p.verdict?.key || '',
    explosive: p.explosive?.level || null, stage: p.stage || x.plan?.stage || '', factors: p.points || {},
  });

  // Coins just judged by a scan, avoided ones included: whether staying away
  // from them was right is part of the record.
  function watchMemes(t) {
    for (const m of lastScan?.memes?.rows || []) if (m.judge) toWatch('meme', m, m.judge, m.priceUsd, t);
  }

  function watchLaunches(t) {
    if (!radar) return;
    watched = watched.filter((x) => t - x < HOUR);
    for (const l of radar.list('all')) {
      const age = t - (l.createdAt || t);
      if (l.seen !== 'created' || age < HUNT.watchLaunchMs[0] || age > HUNT.watchLaunchMs[1] || !(l.market?.priceUsd > 0)) continue;
      if (l.verdict !== 'promising' && (l.verdict !== 'watch' || watched.length >= HUNT.watchPerHour)) continue;
      const p = launchPick(l, t, launchCtx());
      if (p && toWatch('launch', l, p, l.market.priceUsd, t) && l.verdict !== 'promising') watched.push(t);
    }
  }

  // The leverage trades' own results: a trade that made money after its fees.
  const perpSamples = () => (lastScan?.state?.ledger || [])
    .filter((x) => x.status === 'closed' && Number.isFinite(x.R) && x.f)
    .map((x) => ({ at: x.exitAt, x: x.f, y: x.R > 0 }));

  function learnFrom(t) {
    const moved = outcomes.learn(t, { perp: perpSamples() });
    for (const [kind, r] of Object.entries(moved)) if (r.reason !== 'wait') log.info?.(`hunter: weights ${kind}: ${r.reason} on ${r.n} results (AUC ${r.auc?.was} → ${r.auc?.will}, original ${r.auc?.base})`);
  }

  // --- picks -----------------------------------------------------------------------

  function perpBoard() {
    const ledger = lastScan?.state?.ledger || [];
    return strategyBoard({ paper: ledger });
  }

  const paperByStrategy = () => Object.fromEntries(perpBoard().map((b) => [b.id, { n: b.live.n, expectancyR: b.live.expectancyR }]));

  function rank(t) {
    const weights = outcomes.weights();
    const rows = lastScan?.memes?.rows || [];
    judgeRows(rows, { now: t, regime: market(), hot: hotAll, weights });
    const r = buildPicks({
      perps: lastScan?.perps?.results || [],
      launches: radar ? radar.list('all') : [],
      memes: rows,
      now: t,
      paperByStrategy: paperByStrategy(),
      settings,
      regime: market(),
      weights,
      perpsAt: lastScan?.perps?.at || null,
    });
    const list = r.picks.slice(0, 15);
    for (const p of list) p.odds = p.kind === 'perp' ? null : outcomes.oddsFor(p.kind, p.score);
    picks = { at: t, list, compare: list.length > 1 ? comparePicks(list[0], list[1]) : [], counts: r.counts };
  }

  function onScan(result) {
    if (!result) return;
    lastScan = {
      at: now(),
      perps: result.perps || lastScan?.perps || null,
      memes: result.memes || lastScan?.memes || null,
      state: result.state || lastScan?.state || null,
      regime: result.regime || lastScan?.regime || null,
    };
    rank(now());
    watchMemes(now());
  }

  // What a scan needs from the hunter (monitor/scan.mjs).
  const scanHooks = () => ({
    context: () => ({ hot: hotAll, weights: outcomes.weights(), paperByStrategy: paperByStrategy() }),
    enrich: bundles ? (rows) => {
      const born = new Map(rows.map((r) => [r.mint, launchedAt(r)]));
      return bundles.fill([...born.keys()], { born: (m) => born.get(m) });
    } : null,
    digest: () => say.digestLines(snapshot()),
  });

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

  const listening = () => radar?.status().state === 'open';
  const saveEarly = () => save('early.json', { forecasts: forecaster.toJSON(), alerted: earlyAlerted });

  // The early-signal board. The strongest stories are looked up once more for
  // coins of that name already trading, then the board is drawn again with them.
  async function scanEarly(items, t) {
    const board = (older) => earlySignals({ hot: N.hotTerms(trends, t, { limit: 120 }), items, state: trends, now: t, forecaster, recent, older, listening: listening() });
    const first = board(new Map());
    const older = new Map();
    for (const s of first.list.filter((x) => x.level !== 'weak').slice(0, 8)) older.set(s.term, await existing(s.term, t));
    early = { ...board(older), at: t };
    if (early.known) alertEarly(t);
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
      hot = shownHot(t);
      hotAll = everyHot(t);
      recent = recent.filter((k) => t - k.at <= HUNT.recentMs);
      // "No coin yet" means something only once the usual level of each word is known.
      pre = N.warm(trends) ? N.prelaunch(hot, recent, t).slice(0, 20) : [];
      for (const p of pre.filter((x) => x.launches === 0).slice(0, 6)) p.exists = await existing(p.term, t);
      for (const [term] of alertedTerms) if (!hot.some((h) => h.term === term)) alertedTerms.delete(term);
      await scanEarly(items, t);
      save('trends.json', trends);
      saveEarly();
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
      await openTrades(t);
      watchLaunches(t);
      await walkTrades(t);
      ticks += 1;
      try { learnFrom(t); } catch (e) { log.warn(`hunter: weights failed: ${e.message}`); }
      rank(t);
      recent = recent.filter((k) => t - k.at <= HUNT.recentMs);
      pre = pre.map((p) => ({ ...p, launches: N.countLaunches(p, recent, t) }));
      forecaster.step(t, listening());
      // A story keeps its place between two readings of the news; its coins do not wait.
      for (const s of early.list) {
        const on = launchesOn(s.alias, recent, t);
        s.coins = { n: on.length, status: coinStatus(on.length), first: on.slice(0, 3).map((k) => ({ mint: k.mint, sym: k.sym, at: k.at })) };
        if (on.length) s.p = null;
      }
      save('spot.json', spot);
      if (t - lastLearnSave >= 5 * MIN) {
        save('learn.json', learner.toJSON());
        save('outcomes.json', outcomes.toJSON());
        saveEarly();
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
      recent: ledger.slice(-40).reverse().map((x) => ({ coin: x.coin, side: x.side, strategy: x.strategy, status: x.status, reason: x.reason, R: x.R, exitAt: x.exitAt, mfeR: x.mfeR ?? null, maeR: x.maeR ?? null, marks: x.marks || null, score: x.score ?? null, verdict: x.verdict || null })),
      open: tracked.filter((x) => ACTIVE.has(x.status)).slice(-30).map((x) => ({ coin: x.coin, side: x.side, strategy: x.strategy, status: x.status, entry: x.entry, stop: x.curStop ?? x.stop, target: x.target, createdAt: x.createdAt, mfeR: x.mfeR ?? null, maeR: x.maeR ?? null, score: x.score ?? null })),
      horizons: paperHorizons([...ledger, ...tracked]),
      equity: (() => { let s = 0; return closed.map((x) => { s += x.R; return { t: x.exitAt, v: s }; }); })(),
    };
  }

  function spotPaper() {
    const trades = spot.trades;
    const slim = (x) => ({
      id: x.id, kind: x.kind, mint: x.mint, symbol: x.symbol, entry: x.entry, at: x.at, last: x.last, stop: x.stop, half: x.half, status: x.status, exitPx: x.exitPx, exitAt: x.exitAt, exitReason: x.exitReason, pnlPct: x.pnlPct, reason: x.reason, score: x.score,
      tier: x.tier || null, upPct: maxUp(x), downPct: x.trough ? maxDown(x) : null, marks: x.marks || null,
    });
    return {
      stats: spotStats(trades),
      open: trades.filter((x) => x.status === 'open').sort((a, b) => b.at - a.at).slice(0, 40).map(slim),
      closed: trades.filter((x) => x.status === 'closed').sort((a, b) => b.exitAt - a.exitAt).slice(0, 60).map(slim),
      equity: spotEquity(trades),
      watch: { everySec: HUNT.priceEveryMs / 1000, reads: quick.reads, failed: quick.failed },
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
      server: { startedAt, version, persistent, telegram: telegram() },
      radar: st ? { state: st.state, counts: st.counts, early: st.early, hour: radar.hourCount(), lastAt: st.lastAt } : null,
      scans: lastScan ? {
        at: lastScan.at,
        perpsAt: lastScan.perps?.at || null,
        memesAt: lastScan.memes?.at || null,
        universe: lastScan.perps?.universe || null,
        perps: lastScan.perps?.results?.length || 0,
        memes: lastScan.memes?.rows?.length || 0,
      } : null,
      market: market() ? { score: market().score, level: market().level, ar: market().ar, at: market().at, parts: market().parts.map((p) => ({ key: p.key, pts: Math.round(p.pts), text: p.text })) } : null,
      picks: { at: picks.at, list: picks.list.map(slimPick), compare: picks.compare, counts: picks.counts },
      memes: (lastScan?.memes?.rows || []).slice(0, 14).map(slimMeme),
      bundles: bundles ? bundles.recent(t) : {},
      paper: { perps: perpPaper(), spot: spotPaper() },
      learn: learner.summary(),
      outcomes: outcomes.summary(),
      trends: {
        warm: N.warm(trends),
        ticks: trends.ticks,
        updatedAt: trends.updatedAt,
        feeds: Object.fromEntries(Object.entries(feedStatus).map(([k, v]) => [k, { ok: v.ok, fail: v.fail, items: v.items, at: v.at, error: v.error, pausedUntil: v.pausedUntil }])),
        hot: hot.slice(0, 30).map((h) => ({ term: h.term, heat: h.heat, rise: h.rise, sources: h.sources, fresh: h.fresh, first: h.first, crypto: h.crypto, sample: h.sample, launches: h.crypto ? 0 : N.countLaunches(h, recent, t) })),
        // Every hot word a coin's name is matched against, so the phone gives a
        // coin the same trend points as the server.
        match: hotAll.filter((h) => !h.crypto && !h.grim).slice(0, 150).map((h) => [h.term, h.sources, h.first]),
        prelaunch: pre.map((p) => ({ term: p.term, heat: p.heat, sources: p.sources, whyAr: p.whyAr, fresh: p.fresh, first: p.first, sample: p.sample, launches: p.launches, exists: p.exists || null })),
        alerts: trendAlerts.slice(0, 20),
        early: { at: early.at, known: early.known, dropped: early.dropped, list: early.list, record: forecaster.summary() },
      },
      launches: radar ? radar.list('promising').slice(0, 12).map((l) => ({
        mint: l.mint, symbol: l.symbol, name: l.name, score: l.score, verdict: l.verdict, stage: l.stage, createdAt: l.createdAt,
        priceUsd: l.market?.priceUsd ?? null, mcap: l.market?.mcapUsd ?? null, trend: l.trend ? { term: l.trend.term, boost: l.trend.boost } : null, learned: l.learned || null,
      })) : [],
      sources: Object.fromEntries(Object.entries(sourceHealth).filter(([k]) => k.startsWith('feed:')).map(([k, v]) => [k, { ok: v.ok, fail: v.fail, lastError: v.lastError }])),
      quality: sourceReport(sourceHealth, t).filter((x) => x.state !== 'idle'),
    };
  }

  // --- the bot's replies ------------------------------------------------------------------

  // One coin the owner asks about, judged now with what the server already
  // knows. A pair's address, as in a DexScreener link, leads to its coin.
  async function coin(address) {
    const t = now();
    const judge = async (mint) => {
      if (bundles) await bundles.fill([mint], { budgetMs: HUNT.askMs }).catch(() => null);
      return analyzeToken(mint, { settings, onchain: bundles?.facts(mint) || null, ctx: { now: t, regime: market(), hot: hotAll, weights: outcomes.weights() } });
    };
    let row = null;
    if (isMint(address)) row = await judge(address).catch(() => null);
    if (!row) {
      const same = (x) => String(x || '').toLowerCase() === address.toLowerCase();
      const pair = (await searchPairs(address).catch(() => [])).find((p) => same(p.pairAddress) || same(p.baseToken?.address));
      if (pair && pair.baseToken.address !== address) row = await judge(pair.baseToken.address).catch(() => null);
    }
    if (row) {
      const p = { kind: 'meme', title: row.symbol, ...row.judge, odds: outcomes.oddsFor('meme', row.judge.score) };
      return say.coinText(p, { mint: row.mint, name: `${row.name} (${row.symbol})`, price: row.priceUsd, mcap: row.mcap, market: market() });
    }
    // Too new for a price feed: what the launch radar heard.
    const l = radar?.list('all').find((x) => x.mint === address);
    const p = l && launchPick(l, t, launchCtx());
    if (p) return say.coinText(p, { mint: l.mint, name: `${l.name} (${l.symbol})`, price: l.market?.priceUsd, mcap: l.market?.mcapUsd, market: market() });
    if (l) return `🔎 ${say.defang(l.name || l.symbol)}\nالرادار شافها ${f.ago(l.createdAt, t)}، ودرجته إلها ${l.score}/100. لسا ما إلها بيانات كافية لنحكم عليها، والأسلم تستنى.\n${say.DISCLAIMER}`;
    return 'ما لقيت هالعملة على سولانا: ولا إلها زوج تداول ولا الرادار شافها. تأكد من العنوان.';
  }

  const feedsUp = () => ({ feedsOk: Object.values(feedStatus).filter((x) => x.fails === 0 && x.at).length, feeds: feeds.length, upMin: Math.round((now() - startedAt) / MIN) });
  const replies = {
    top: () => say.topText(snapshot()),
    early: () => say.earlyText(snapshot()),
    trends: () => say.trendsText(snapshot()),
    market: () => say.marketText(snapshot()),
    paper: () => say.paperText(snapshot()),
    learn: () => say.learnText(snapshot()),
    status: () => say.statusText(snapshot(), feedsUp()),
    coin,
  };

  return {
    onLaunch,
    onMigrate,
    onScan,
    scanHooks,
    outcomes,
    tick,
    priceTick,
    newsTick,
    snapshot,
    health,
    replies,
    learner,
    save() {
      save('learn.json', learner.toJSON());
      save('outcomes.json', outcomes.toJSON());
      saveEarly();
      save('spot.json', spot);
      save('trends.json', trends);
      save('recent-launches.json', recent);
    },
  };
}

export function hunterLine(s) {
  const sp = s.paper.spot.stats;
  const w = s.paper.spot.watch;
  return `hunter: ${s.picks.list.length} pick(s)${s.picks.list[0] ? `, best ${s.picks.list[0].title} ${s.picks.list[0].score}` : ''}; `
    + `spot paper ${sp.open} open, ${sp.n} closed, prices every ${w.everySec} s: ${w.reads} read, ${w.failed} failed; learner ${s.learn.labelled} labelled (${s.learn.pending} pending, ready ${s.learn.ready}); `
    + `trends ${s.trends.ticks} tick(s), ${s.trends.hot.length} hot, ${s.trends.alerts.length} alert(s); `
    + `feeds ${Object.entries(s.trends.feeds).map(([k, v]) => `${k}:${v.error ? 'x' : v.items}`).join(' ')}`;
}
