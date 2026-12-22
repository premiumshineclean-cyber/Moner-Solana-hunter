// The first blocks of the coins the scans keep finding, read from the chain and
// kept on disk. Who bought together with the creation never changes, so each
// coin is read once; what they still hold is read again every two hours. This
// is what lets the safety screen finish when trench.bot does not answer.
import { firstBlock, heldNow, rpcClient } from '../docs/js/data/chain.js';
import { readJson, writeJson } from './store.mjs';

const MIN = 60_000;
// `reader` changes with how a first block is read: what an older one wrote is
// neither used nor kept from being read again.
export const BUNDLE = { reader: 3, budgetMs: 80_000, soonMs: 10 * MIN, refreshMs: 120 * MIN, retryMs: 45 * MIN, giveUpMs: 24 * 60 * MIN, keep: 800, showMs: 48 * 60 * MIN };

const fin = (x) => typeof x === 'number' && Number.isFinite(x);
const r2 = (x) => Math.round(x * 100) / 100;

export function createBundleBook({ file = null, rpcUrl = '', now = () => Date.now(), log = console, read = firstBlock, held = null } = {}) {
  const book = new Map(Object.entries((file && readJson(file, null)) || {}));
  let busy = false;

  const save = () => {
    if (!file) return;
    while (book.size > BUNDLE.keep) book.delete(book.keys().next().value);
    try { writeJson(file, Object.fromEntries(book)); } catch (e) { log.warn(`bundles: could not save: ${e.message}`); }
  };

  // What the facts engine takes. A reading that missed part of the block only
  // counts when it already shows a bundle: it can hide one, not invent one.
  function facts(mint) {
    const b = book.get(mint);
    if (!b || b.v !== BUNDLE.reader || !fin(b.bought) || (b.partial && b.bought < 10)) return null;
    return { bundled: fin(b.now) ? b.now : b.bought, bundleBought: b.bought, snipers: NaN, at: b.at };
  }

  const due = (mint, t, createdAt) => {
    const b = book.get(mint);
    if (!b || b.v !== BUNDLE.reader) return true;
    if (b.failAt) {
      // Given up on while its launch time was not known: worth another try once it is.
      if (b.tooMany && !b.timed && createdAt > 0) return true;
      return t - b.failAt >= (b.tooMany && (b.jumped || !b.timed) ? BUNDLE.giveUpMs : b.soon ? BUNDLE.soonMs : BUNDLE.retryMs);
    }
    return Boolean(b.accounts?.length) && b.now > 0.5 && t - b.at >= BUNDLE.refreshMs;
  };

  async function one(mint, createdAt) {
    const t = now();
    const b = book.get(mint);
    if (b && b.v === BUNDLE.reader && !b.failAt) {
      const left = await (held || ((m, a) => heldNow(m, a, rpcClient(rpcUrl, { background: true }))))(mint, b.accounts);
      if (left !== null) Object.assign(b, { now: r2(Math.min(b.bought, (left / b.supply) * 100)), at: t });
      return 'refreshed';
    }
    let r;
    try { r = await read(mint, { rpcUrl, now, createdAt }); } catch (e) { r = { error: e.message }; }
    book.delete(mint);
    if (r.tooMany || r.error || !fin(r.bundlePct) || (r.partial && r.bundlePct < 10)) {
      // A node that was busy or had not caught up may well answer next time.
      const soon = Boolean(r.soon || r.partial || (r.error && !r.why && !r.implausible));
      book.set(mint, { v: BUNDLE.reader, failAt: t, soon, tooMany: Boolean(r.tooMany), jumped: Boolean(r.jumped), timed: createdAt > 0, why: r.why || (r.tooMany ? 'too many trades' : r.error || 'partial') });
      return 'failed';
    }
    book.set(mint, { v: BUNDLE.reader, bought: r2(r.bundlePct), now: fin(r.bundleNowPct) ? r2(r.bundleNowPct) : null, n: r.bundlers, partial: Boolean(r.partial), accounts: r.accounts?.slice(0, 60) || [], supply: r.supply, at: t });
    return 'read';
  }

  return {
    facts,
    // Reads what is due among these coins, in their order, within the budget;
    // `born(mint)` is when a coin launched, if known. The coins already known are
    // answered at once either way.
    async fill(mints, { budgetMs = BUNDLE.budgetMs, born = () => NaN } = {}) {
      const count = { read: 0, refreshed: 0, failed: 0 };
      const why = {};
      if (!busy) {
        busy = true;
        const t0 = now();
        try {
          for (const m of mints) {
            const createdAt = born(m);
            if (!due(m, now(), createdAt)) continue;
            if (now() - t0 > budgetMs) break;
            const got = await one(m, createdAt);
            count[got] += 1;
            if (got === 'failed') why[book.get(m).why] = (why[book.get(m).why] || 0) + 1;
          }
        } finally {
          busy = false;
          if (count.read + count.refreshed + count.failed) {
            save();
            const reasons = Object.entries(why).map(([k, n]) => `${n} ${k}`).join(', ');
            log.log?.(`first blocks: ${count.read} read, ${count.refreshed} refreshed, ${count.failed} failed${reasons ? ` (${reasons})` : ''}`);
          }
        }
      }
      const out = new Map(mints.map((m) => [m, facts(m)]).filter(([, f]) => f));
      out.count = count;
      return out;
    },
    // Recent readings for the app, which cannot do this many reads itself.
    recent(t = now()) {
      const out = {};
      for (const [m, b] of book) if (b.v === BUNDLE.reader && fin(b.bought) && !b.partial && t - b.at < BUNDLE.showMs) out[m] = [b.bought, fin(b.now) ? b.now : null, b.at];
      return out;
    },
    size: () => book.size,
    save,
  };
}
