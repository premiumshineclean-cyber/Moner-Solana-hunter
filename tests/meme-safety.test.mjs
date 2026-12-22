import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { screen, screenAr, RULES, REQUIRED, FIELD_AR, fromRugcheck, buildScreenInput } from '../docs/js/engines/memeSafety.js';
import { screenCases } from './screen-cases.mjs';

const ref = JSON.parse(readFileSync(new URL('./fixtures/screen_reference.json', import.meta.url), 'utf8'));

test('port matches the original Python screen on every reference case', () => {
  const cases = screenCases(ref.count, ref.seed);
  const T = (i) => ref.texts[i];
  let mismatches = 0;
  cases.forEach((input, n) => {
    const [v, f, w, u, notes] = ref.expected[n];
    const want = { verdict: T(v), hard_red_flags: f.map(T), warnings: w.map(T), unknown_required: u.map(T), notes: notes.map(T) };
    try { assert.deepEqual(screen(input), want); } catch (e) {
      mismatches += 1;
      if (mismatches <= 3) console.error('case', n, JSON.stringify(input), e.message);
    }
  });
  assert.equal(mismatches, 0);
  assert.ok(cases.length >= 2000);
});

test('every verdict and reason has Arabic text', () => {
  for (const r of RULES) assert.ok(r[4] && r[4].length > 5, r[0]);
  for (const f of REQUIRED) assert.ok(FIELD_AR[f]);
  const all = screenAr({ honeypot: true, top10_pct: 25, age_minutes: 5, market_cap_usd: 1, volume_24h_usd: 9 });
  assert.equal(all.level, 'avoid');
  for (const list of Object.values(all.ar)) {
    for (const s of [].concat(list)) assert.equal(typeof s, 'string');
  }
  assert.ok(!JSON.stringify(screenAr({}).ar).includes('آمنة'), 'never call a coin safe');
});

const PAIR = 'PAIR11111111111111111111111111111111111111';
const pumpReport = {
  mint: 'MINTpump', tokenProgram: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  token: { mintAuthority: null, freezeAuthority: null, supply: 1_000_000_000_000_000, decimals: 6 },
  mintAuthority: null, freezeAuthority: null,
  creator: 'DEV', creatorBalance: 30_000_000_000_000,
  topHolders: [
    { address: 'CURVEATA', owner: PAIR, pct: 80.5, insider: false },
    { address: 'W1', owner: 'O1', pct: 6.2, insider: false },
    { address: 'W2', owner: 'O2', pct: 4.1, insider: true },
    ...Array.from({ length: 12 }, (_, k) => ({ address: `X${k}`, owner: `Y${k}`, pct: 1, insider: false })),
  ],
  knownAccounts: { [PAIR]: { name: 'Pump Fun', type: 'AMM' } },
  markets: [{ pubkey: PAIR, marketType: 'pump_fun', lp: { lpLockedPct: 0 } }],
  totalHolders: 420,
  risks: [{ name: 'Low Liquidity', level: 'warn', description: 'x' }],
};

test('RugCheck mapping excludes the bonding curve and computes shares', () => {
  const { out, details } = fromRugcheck(pumpReport, { dexId: 'pumpfun', pairAddress: PAIR });
  assert.equal(out.mint_revoked, true);
  assert.equal(out.freeze_revoked, true);
  assert.equal(out.honeypot, false);
  assert.equal(out.sell_tax, 0);
  assert.equal(out.lp_burned_or_locked, true);
  assert.equal(out.max_single_holder_pct, 6.2);
  assert.equal(out.top10_pct, 6.2 + 4.1 + 8);
  assert.equal(out.insiders_pct, 4.1);
  assert.equal(out.dev_pct, 3);
  assert.equal(out.holders, 420);
  assert.equal(details.excludedPools, 1);
});

test('Token-2022 extensions that can block selling count as a honeypot', () => {
  const r = fromRugcheck({
    tokenProgram: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', mintAuthority: null, freezeAuthority: null,
    token_extensions: { permanentDelegate: { delegate: 'X' } }, transferFee: { pct: 12 },
  });
  assert.equal(r.out.honeypot, true);
  assert.equal(r.out.sell_tax, 12);
  const clean = fromRugcheck({ tokenProgram: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', token_extensions: { metadataPointer: {} } });
  assert.equal(clean.out.honeypot, false);
});

test('unlocked LP on a normal pool fails; missing bundles keep the verdict incomplete', () => {
  const r = fromRugcheck({ ...pumpReport, markets: [{ pubkey: 'P', marketType: 'raydium', lp: { lpLockedPct: 20 } }], knownAccounts: {} }, { dexId: 'raydium', pairAddress: 'P' });
  assert.equal(r.out.lp_burned_or_locked, false);
  const { input, sources } = buildScreenInput({ rug: pumpReport, pair: { dexId: 'pumpfun', pairAddress: PAIR, liquidity: { usd: 50000 }, info: { socials: [{ type: 'twitter', url: 'https://x.com/a' }] } } });
  assert.equal(sources.liquidity_usd, 'dexscreener');
  assert.equal(screen(input).verdict, 'INCOMPLETE - check the unknown fields before deciding');
  assert.deepEqual(screen(input).unknown_required, ['bundled_pct']);
  const done = buildScreenInput({ rug: pumpReport, pair: { dexId: 'pumpfun', pairAddress: PAIR }, manual: { bundled_pct: 3, dev_pct: '' } });
  assert.equal(done.sources.bundled_pct, 'manual');
  assert.equal(done.sources.dev_pct, 'rugcheck', 'empty manual entries do not override');
  assert.equal(screen(done.input).verdict, 'CAUTION - small size only');
});
