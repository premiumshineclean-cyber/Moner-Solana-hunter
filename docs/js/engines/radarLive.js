// The launch radar while it runs: the PumpPortal stream, metadata, DexScreener
// market and news polling, the on-chain check, followed wallets and alerts.
// Used by the app (radarRuntime.js) and by the always-on watcher (monitor/live.mjs).
import { fetchJSON } from '../data/http.js';
import { openStream } from '../data/pumpportal.js';
import { launchForensics, walletBuys, earlySignatures } from '../data/chain.js';
import { pairsFor } from '../data/solana.js';
import { screenToken, toRow } from './memes.js';
import * as R from './radar.js';
import { noteTrace } from './launchTrace.js';

const DS = 'https://api.dexscreener.com';
const KEEP = 400;
const META_WINDOW_MS = 10 * 60_000;
const AUTO_CHECK_MS = 30 * 60_000;

// How long after its creation a launch's first blocks are read: its creation
// slot and the next three are confirmed by then, and few trades have followed.
const EARLY_READ_MS = 12_000;
// A read the node failed, or one that did not find the creation yet, is tried
// once more this long after.
const EARLY_RETRY_MS = 30_000;

export function createRadar({ getSettings, onChange = () => {}, onAlert = () => {}, onLaunch = () => {}, onMigrate = () => {}, history = null, now = () => Date.now(), timers = globalThis, throttleMs = 1000, earlyMs = EARLY_READ_MS, earlyRetryMs = EARLY_RETRY_MS } = {}) {
  const launches = new Map();
  let hist = R.loadHistory(history?.load?.());
  const news = [];
  const alerts = [];
  const raw = [];
  const status = { state: 'idle', counts: { create: 0, migrate: 0, other: 0 }, early: { tried: 0, ok: 0, busy: 0, missing: 0, failed: 0 }, startedAt: 0, lastAt: 0, wait: 0, reason: '' };
  const lastSig = {};
  const fired = new Set();
  const metaQueue = [];
  const checkQueue = [];
  let metaBusy = 0;
  let checkBusy = false;
  let walletsBusy = false;
  let stream = null;
  let loops = [];
  let kicks = [];
  const earlyTimers = new Set();
  let changeTimer = null;
  const settings = () => {
    const s = getSettings() || {};
    return { ...s, radarKeywords: s.radarKeywords || [], trackedDevs: s.trackedDevs || [], trackedWallets: s.trackedWallets || [] };
  };

  function changed() {
    if (changeTimer) return;
    changeTimer = timers.setTimeout(() => { changeTimer = null; onChange(); }, throttleMs);
  }

  function alert(l, kind, title, body, level = 'info') {
    const key = `${l.mint}|${kind}`;
    if (fired.has(key)) return;
    fired.add(key);
    const a = { key, mint: l.mint, symbol: l.symbol, kind, title, body, level, at: now(), url: `#/launch/${l.mint}` };
    alerts.unshift(a);
    if (alerts.length > 40) alerts.length = 40;
    if (settings().radarAlerts !== false) onAlert(a);
  }

  const pinned = (l) => l.trackedDev || l.keyword || l.smartBuys?.length || l.verdict === 'promising' || l.opened;
  function trim() {
    if (launches.size <= KEEP) return;
    for (const [mint, l] of launches) {
      if (launches.size <= KEEP) break;
      if (!pinned(l)) launches.delete(mint);
    }
    // Everything pinned and still too many: drop the oldest anyway.
    for (const mint of launches.keys()) {
      if (launches.size <= KEEP) break;
      launches.delete(mint);
    }
  }

  function summary(l) {
    const bad = l.flags?.find((f) => f.level === 'danger' || f.level === 'warn');
    const good = l.flags?.filter((f) => f.level === 'good').slice(0, 2).map((f) => f.text).join('، ');
    return [l.name, good, bad ? `انتبه: ${bad.text}` : '', 'افتحها لتشوف خطة الدخول والخروج.'].filter(Boolean).join(' — ');
  }

  // What the safety screen found, for a launch the chain check could not measure.
  const SCREEN_NOTE = { passed: ' ✓ اجتازت الفحص الأمني', caution: ' (الفحص الأمني نبّه: حجم صغير بس)', incomplete: ' (الفحص الأمني ناقص)' };

  function maybeScoreAlert(l) {
    if (l.verdict !== 'promising' || !l.forensics || l.forensics.running || l.safety?.running) return;
    const fz = l.forensics;
    const screened = !l.safety?.error && SCREEN_NOTE[l.safety?.level];
    const note = (fz.error || fz.tooMany) && screened ? screened
      : fz.error ? ' (فحص السلسلة ما اكتمل)' : fz.tooMany ? ' (ما انفحصت السلسلة: عمليات كتير)' : fz.partial ? ' (فحص السلسلة ناقص)' : ' ✓ فحص السلسلة';
    alert(l, 'score', `🎯 ${l.symbol || R.shortAddr(l.mint)}: إطلاق واعد ${l.score}/100${note}`, summary(l), 'good');
  }

  function rescore(l) {
    const s = settings();
    const r = R.scoreLaunch(l, { now: now(), minScore: Number(s.radarMinScore) || 70 });
    l.score = r.score;
    l.verdict = r.verdict;
    l.flags = r.flags;
    l.stage = r.stage;
    l.progress = r.progress;
    if (l.verdict === 'promising' && !l.forensics && now() - l.createdAt < AUTO_CHECK_MS && checkQueue.length < 3) inspect(l.mint);
    else maybeScoreAlert(l);
  }

  // --- stream --------------------------------------------------------------------

  function onMessage(text) {
    raw.unshift(text.length > 600 ? `${text.slice(0, 600)}…` : text);
    if (raw.length > 20) raw.length = 20;
    status.lastAt = now();
    const ev = R.parsePumpMessage(text, now());
    if (ev.kind === 'create') addLaunch(ev.launch);
    else if (ev.kind === 'migrate') migrate(ev);
    else status.counts.other += 1;
    changed();
  }

  function addLaunch(l) {
    if (launches.has(l.mint)) return;
    status.counts.create += 1;
    const s = settings();
    const c = R.noteLaunch(hist, l, now());
    l.creatorCount = c.creatorCount;
    l.cloneCount = c.cloneCount;
    l.trackedDev = Boolean(l.creator && s.trackedDevs.includes(l.creator));
    l.keyword = R.matchKeyword(l, s.radarKeywords);
    launches.set(l.mint, l);
    trim();
    try { onLaunch(l); } catch { /* a hook never stops the radar */ }
    rescore(l);
    if (l.trackedDev) alert(l, 'dev', `🚀 مطوّر من قائمتك أطلق ${l.symbol || 'عملة'}`, `${l.name} — لحظة الإنشاء. افحصها قبل ما تدخل.`, 'good');
    else if (l.keyword) alert(l, 'kw', `🔔 عملة جديدة بكلمتك «${l.keyword}»: ${l.symbol}`, `${l.name} — لحظة الإنشاء.`, 'info');
    const plausible = !(R.devBuyPct(l) > 20) && l.creatorCount < 3;
    if (l.uri && (l.trackedDev || l.keyword || plausible)) queueMeta(l);
    if (l.trackedDev || l.keyword || plausible) readEarly(l);
  }

  // A launch's first blocks, read a few seconds after it is created while it
  // still has few trades. A promising launch is usually checked later, when it
  // has thousands, too many to page back to its creation; the check uses this.
  // Each launch ends as ok, busy (too many trades already), missing (the node
  // had not caught up) or failed; without its read the check pages instead.
  function readEarly(l, retry = false) {
    if (!retry) status.early.tried += 1;
    const id = timers.setTimeout(async () => {
      earlyTimers.delete(id);
      if (launches.get(l.mint) !== l || l.earlySigs) return;
      let reason = 'failed';
      try {
        const s = settings();
        const r = await earlySignatures(l.mint, { creation: l.signature, rpcUrl: s.rpcUrl, pages: Number(s.forensicsPages) || 3 });
        if (r.complete) l.earlySigs = r.early;
        reason = r.complete ? 'ok' : r.reason === 'busy' ? 'busy' : 'missing';
      } catch { /* counted as failed */ }
      if (!stream || launches.get(l.mint) !== l) return;
      if (!retry && (reason === 'failed' || reason === 'missing')) {
        readEarly(l, true);
        return;
      }
      l.early = reason;
      status.early[reason] += 1;
    }, retry ? earlyRetryMs : earlyMs);
    earlyTimers.add(id);
  }

  function migrate(ev) {
    status.counts.migrate += 1;
    let l = launches.get(ev.mint);
    if (!l) {
      l = R.stubLaunch(ev.mint, now(), 'migrated');
      launches.set(ev.mint, l);
      trim();
    }
    l.migrated = true;
    l.migratedAt = now();
    try { onMigrate(l); } catch { /* a hook never stops the radar */ }
    rescore(l);
    if (l.seen === 'created' && l.score >= (Number(settings().radarMinScore) || 70) - 10 && l.verdict !== 'danger') {
      alert(l, 'mig', `🎓 ${l.symbol} تخرجت`, 'بعد التخرج اشتري عند إعادة اختبار مستوى التخرج، مش على أول شمعة.', 'info');
    }
  }

  // --- metadata ------------------------------------------------------------------

  function queueMeta(l) {
    if (l.metaStatus !== 'pending' || metaQueue.includes(l)) return;
    metaQueue.push(l);
    pumpMeta();
  }

  function pumpMeta() {
    while (metaBusy < 3 && metaQueue.length) {
      const l = metaQueue.shift();
      if (now() - l.createdAt > META_WINDOW_MS) { l.metaStatus = 'skipped'; continue; }
      metaBusy += 1;
      fetchMeta(l).finally(() => {
        metaBusy -= 1;
        rescore(l);
        changed();
        pumpMeta();
      });
    }
  }

  async function fetchMeta(l) {
    const url = R.metaUrl(l.uri);
    if (!url) { l.metaStatus = 'failed'; return; }
    try {
      l.meta = R.cleanMeta(await fetchJSON(url, { source: 'ipfs', limiter: 'ipfs', timeoutMs: 8000, retries: 1 }));
      l.metaStatus = 'ok';
      if (!l.keyword) {
        const k = R.matchKeyword(l, settings().radarKeywords);
        if (k) {
          l.keyword = k;
          alert(l, 'kw', `🔔 عملة جديدة بكلمتك «${k}»: ${l.symbol}`, l.meta.description || l.name, 'info');
        }
      }
    } catch {
      l.metaStatus = 'failed';
    }
  }

  // --- DexScreener: market and news --------------------------------------------

  async function pollMarket() {
    const t = now();
    const want = (l) => l.opened || l.trackedDev || l.keyword || l.smartBuys?.length || l.migrated || (l.score >= 45 && t - l.createdAt < 90 * 60_000);
    const rank = (l) => (l.opened ? 4 : 0) + (l.trackedDev || l.keyword || l.smartBuys?.length ? 3 : 0) + (l.verdict === 'promising' ? 2 : 0) + l.score / 100;
    const pick = [...launches.values()].filter(want).sort((a, b) => rank(b) - rank(a)).slice(0, 30);
    if (!pick.length) return;
    try {
      const pairs = await fetchJSON(`${DS}/tokens/v1/solana/${pick.map((l) => l.mint).join(',')}`, { source: 'dexscreener', limiter: 'dexscreenerPairs' });
      for (const l of pick) {
        const m = R.marketFromPairs(pairs, l.mint, t);
        if (m) { R.applyMarket(l, m); noteTrace(l, t); }
        rescore(l);
      }
      changed();
    } catch { /* next round */ }
  }

  async function pollNews() {
    const s = settings();
    const fresh = [];
    for (const [path, kind] of [['/token-profiles/latest/v1', 'profile'], ['/token-boosts/latest/v1', 'boost']]) {
      try {
        const items = await fetchJSON(`${DS}${path}`, { source: 'dexscreener' });
        fresh.push(...R.mergeNews(news, items, kind, now()));
      } catch { /* next round */ }
    }
    for (const n of fresh) {
      const l = launches.get(n.mint);
      if (l && !l.news) { l.news = n.kind; rescore(l); }
      const k = R.matchKeyword({ name: '', symbol: '', meta: { description: n.description } }, s.radarKeywords);
      if (k) alert({ mint: n.mint, symbol: '' }, `news-${n.kind}`, `📰 خبر بكلمتك «${k}»`, n.description || 'مشروع جديد على DexScreener', 'info');
    }
    if (fresh.length) changed();
  }

  // --- followed wallets ------------------------------------------------------------

  async function pollWallets() {
    const s = settings();
    const list = s.trackedWallets.filter(R.isAddress).slice(0, 10);
    if (!list.length || walletsBusy) return;
    walletsBusy = true;
    try {
      for (const w of list) {
        try {
          const r = await walletBuys(w, { since: lastSig[w] || '', init: !(w in lastSig), rpcUrl: s.rpcUrl });
          lastSig[w] = r.latest;
          for (const b of r.buys) {
            let l = launches.get(b.mint);
            if (!l) {
              l = R.stubLaunch(b.mint, now(), 'wallet');
              launches.set(b.mint, l);
              trim();
            }
            l.smartBuys = [...(l.smartBuys || []).filter((x) => x.wallet !== w), { wallet: w, at: b.at || now() }].slice(-5);
            rescore(l);
            alert(l, `w:${w}:${b.signature}`, `👛 محفظة من قائمتك اشترت ${l.symbol || R.shortAddr(b.mint)}`, `${R.shortAddr(w)}. استعمل المحافظ للاكتشاف مش للنسخ الأعمى: كتير منها بتشتري وبتبيع على اللي بينسخوها.`, 'info');
          }
        } catch { /* this wallet next round */ }
      }
    } finally {
      walletsBusy = false;
      changed();
    }
  }

  // --- on-chain check --------------------------------------------------------------

  function inspect(mint) {
    const l = launches.get(mint);
    if (!l) return Promise.resolve(null);
    if (l.forensics?.running) return l.forensics.promise;
    let done;
    const promise = new Promise((res) => { done = res; });
    l.forensics = { running: true, promise };
    checkQueue.push({ l, done });
    runChecks();
    changed();
    return promise;
  }

  async function runChecks() {
    if (checkBusy) return;
    const job = checkQueue.shift();
    if (!job) return;
    checkBusy = true;
    const { l, done } = job;
    try {
      const s = settings();
      l.forensics = await launchForensics(l.mint, {
        dev: l.creator, curve: l.curve, migrated: l.migrated, devBuyTokens: l.devBuyTokens, supply: R.PUMP.supply, rpcUrl: s.rpcUrl, now,
        earlySigs: l.earlySigs || null, pages: Number(s.forensicsPages) || 3, maxTx: Number(s.forensicsMaxTx) || 20,
      });
    } catch (e) {
      l.forensics = { error: e?.message || 'تعذّر الفحص', checkedAt: now() };
    }
    if (l.forensics.tooMany || l.forensics.error) {
      l.safety = { running: true };
      l.safety = await safetyScreen(l);
    } else {
      // Measured on chain this time: an earlier screen no longer stands in for it.
      delete l.safety;
    }
    checkBusy = false;
    rescore(l);
    if (l.forensics.devSold && (l.opened || l.trackedDev || l.keyword || l.smartBuys?.length)) {
      alert(l, 'devsold', `🚨 مطوّر ${l.symbol || R.shortAddr(l.mint)} باع`, 'إذا معك منها: اطلع 100%.', 'danger');
    }
    changed();
    done(l.forensics);
    runChecks();
  }

  // A launch the chain check could not measure (too many trades to reach its
  // creation, as with most coins that graduated before the radar saw them, or
  // the node failing) gets the meme section's safety screen: RugCheck and
  // trench.bot on its most traded pair.
  async function safetyScreen(l) {
    try {
      const pair = (await pairsFor([l.mint])).get(l.mint);
      if (!pair) return { error: 'ما لقينا زوج تداول على DexScreener', checkedAt: now() };
      const r = await screenToken(toRow(pair));
      if (!r.sources || !Object.values(r.sources).includes('rugcheck')) return { error: r.errors?.[0] || 'RugCheck ما جاوب', checkedAt: now() };
      return { level: r.screen.level, ar: r.screen.ar, checkedAt: now() };
    } catch (e) {
      return { error: e?.message || 'تعذّر الفحص الأمني', checkedAt: now() };
    }
  }

  // A token opened from a link or a news item: read it from DexScreener.
  async function lookup(mint) {
    if (!R.isAddress(mint)) throw new Error('عنوان العملة غير صالح');
    let l = launches.get(mint);
    if (!l) {
      l = R.stubLaunch(mint, now(), 'opened');
      launches.set(mint, l);
      trim();
    }
    l.opened = true;
    const pairs = await fetchJSON(`${DS}/tokens/v1/solana/${mint}`, { source: 'dexscreener', limiter: 'dexscreenerPairs' });
    const m = R.marketFromPairs(pairs, mint, now());
    if (m) { R.applyMarket(l, m); noteTrace(l, now()); }
    const n = news.find((x) => x.mint === mint);
    if (n && !l.news) l.news = n.kind;
    rescore(l);
    changed();
    return l;
  }

  function saveHistory() {
    hist = R.pruneHistory(hist, now());
    try { history?.save?.(hist); } catch { /* storage full */ }
  }

  const byRecent = (a, b) => b.createdAt - a.createdAt;
  return {
    start() {
      if (stream) return;
      status.startedAt = now();
      stream = openStream({
        onMessage,
        timers,
        onStatus: (st) => {
          status.state = st.state;
          status.wait = st.wait || 0;
          status.reason = st.reason || '';
          changed();
        },
      });
      loops = [
        timers.setInterval(pollMarket, 30_000),
        timers.setInterval(pollNews, 90_000),
        timers.setInterval(pollWallets, 60_000),
        timers.setInterval(saveHistory, 60_000),
      ];
      kicks = [timers.setTimeout(pollNews, 1500), timers.setTimeout(pollWallets, 3000)];
    },
    stop() {
      if (stream) stream.close();
      stream = null;
      for (const id of loops) timers.clearInterval(id);
      for (const id of kicks) timers.clearTimeout(id);
      for (const id of earlyTimers) timers.clearTimeout(id);
      loops = [];
      kicks = [];
      earlyTimers.clear();
      saveHistory();
      status.state = 'idle';
      changed();
    },
    get running() { return Boolean(stream); },
    get(mint) { return launches.get(mint) || null; },
    list(filter = 'promising') {
      const all = [...launches.values()];
      if (filter === 'promising') return all.filter((l) => l.verdict === 'promising').sort((a, b) => b.score - a.score || byRecent(a, b));
      if (filter === 'graduating') return all.filter((l) => l.stage === 'graduating').sort((a, b) => b.progress - a.progress);
      if (filter === 'migrated') return all.filter((l) => l.migrated).sort((a, b) => (b.migratedAt || b.createdAt) - (a.migratedAt || a.createdAt));
      if (filter === 'mine') return all.filter((l) => l.trackedDev || l.keyword || l.smartBuys?.length).sort(byRecent);
      return all.sort(byRecent);
    },
    count(filter) { return this.list(filter).length; },
    hourCount() {
      const cut = now() - 3600_000;
      let n = 0;
      for (const l of launches.values()) if (l.seen === 'created' && l.createdAt >= cut) n += 1;
      return n;
    },
    news: () => news,
    alerts: () => alerts,
    raw: () => raw,
    status: () => ({ ...status, counts: { ...status.counts }, early: { ...status.early } }),
    inspect,
    lookup,
    open(mint) {
      const l = launches.get(mint);
      if (l) l.opened = true;
      return l;
    },
    // Settings changed: re-read keywords and followed developers for every launch.
    refresh() {
      const s = settings();
      for (const l of launches.values()) {
        l.trackedDev = Boolean(l.creator && s.trackedDevs.includes(l.creator));
        l.keyword = R.matchKeyword(l, s.radarKeywords);
        rescore(l);
      }
      changed();
    },
    plan(mint) {
      const l = launches.get(mint);
      return l ? R.launchPlan(l, settings(), now(), l.market?.priceUsd) : null;
    },
    rescore(mint) {
      const l = launches.get(mint);
      if (!l) return null;
      rescore(l);
      changed();
      return l;
    },
    pollMarket,
    pollNews,
    pollWallets,
    saveHistory,
  };
}
