// Program accounts are not people. A pump.fun bonding curve receives the minted
// supply, a Mayhem Mode coin's agent receives a second billion, and a pool holds
// the liquidity: none of them is a bundle buyer, a sniper or a top holder. A
// reading above 100% is refused, and the public Solana endpoints fall back to
// each other with a message the user can act on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import * as R from '../docs/js/engines/radar.js';
import * as C from '../docs/js/data/chain.js';
import { setFetch, relaxLimits } from '../docs/js/data/http.js';

relaxLimits();

// Checked against @noble/curves' ed25519 when these tests were written. The last
// two program addresses are pump.fun's global account and Raydium's authority.
const WALLETS = ['6WKvVHkyoHXJVzkwTm3TWmCFUuYeCwZMt99b2StL6GLB', '65hnvY8WXYVYxtcYAeCYfYuM4pNceix4mHZSWM8BQ1sV', 'DHjbdmJueWV3cD2UgHwJ3MRDVwzecu1bDDurWV347yuf', 'Lu2GCVgVJWKWyFWuE6zoLUHVt1atFmhWoDkFGaxJzHL', 'EaZ2TxV5YgHSVEG9AFrCtET1HMHKPGAmsE9Dot8mVLD4'];
const PROGRAMS = ['ENfjcMdiRxRHZMZwrYxNSd1fAipoyUH3GXsmJLmusz6t', '3DZKatJDRsK6iKPYx42hHocaHwXVpzSXJR59CMPtJnS8', '4wTV1YmiEkRvAtNtsSGPtUrqRYQMe5SKy2uB4Jjaxnjf', '5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1'];
const [DEV, BUNDLER, SNIPER, WHALE, HOLDER] = WALLETS;
const [CURVE, AGENT, , POOL] = PROGRAMS;
const MINT = '3TmEJfvjnF7tER89F9MMwJuHXynZXCc6S2CbtVdapump';
const OTHER_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const NOW = 1_800_000_000_000;

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58(bytes) {
  let n = 0n;
  for (const x of bytes) n = n * 256n + BigInt(x);
  let s = '';
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const x of bytes) { if (x !== 0) break; s = `1${s}`; }
  return s;
}

const bal = (mint, owner, ui) => ({ mint, owner, uiTokenAmount: { amount: String(Math.round(ui * 1e6)), decimals: 6, uiAmount: ui, uiAmountString: String(ui) } });
const tx = (payer, pre, post) => ({ transaction: { message: { accountKeys: [{ pubkey: payer, signer: true }] } }, meta: { err: null, preTokenBalances: pre, postTokenBalances: post } });
// Newest first, as getSignaturesForAddress answers.
const SIGS = [
  { signature: 'snipe', slot: 102, err: null },
  { signature: 'bundle', slot: 100, err: null },
  { signature: 'create', slot: 100, err: null },
];
// A launch: the developer buys 3.4% while creating, a bundle wallet buys 2% in
// the same block, and a sniper buys 1% two blocks later.
const launchTxs = (mint, extraMinted = []) => ({
  create: tx(DEV, [], [bal(mint, CURVE, 966e6), bal(mint, DEV, 34e6), ...extraMinted.map(([o, a]) => bal(mint, o, a))]),
  bundle: tx(BUNDLER, [bal(mint, CURVE, 966e6)], [bal(mint, CURVE, 946e6), bal(mint, BUNDLER, 20e6)]),
  snipe: tx(SNIPER, [bal(mint, CURVE, 946e6)], [bal(mint, CURVE, 936e6), bal(mint, SNIPER, 10e6)]),
});
const close = (a, b) => Math.abs(a - b) < 1e-9;
const launchOf = (forensics) => ({
  mint: MINT, seen: 'created', createdAt: NOW - 60_000, creatorCount: 1, cloneCount: 0,
  metaStatus: 'ok', meta: { twitter: 'https://x.com/goodcat', telegram: '', website: '' }, forensics,
});

test('wallets are on the ed25519 curve, program addresses are off it', () => {
  for (let k = 0; k < 40; k++) {
    const der = generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' });
    const raw = der.subarray(der.length - 32);
    const key = b58(raw);
    assert.equal(R.isOnCurve(key), true, key);
    assert.deepEqual([...R.base58Bytes(key)], [...raw]);
  }
  for (const w of WALLETS) assert.equal(R.isOnCurve(w), true, w);
  for (const p of PROGRAMS) assert.equal(R.isOnCurve(p), false, p);
  assert.equal(R.isOnCurve('not-an-address'), null);
  assert.equal(R.isOnCurve('111'), null, 'three bytes are not an address');
});

test('the curve\'s minted supply is not a bundle when the curve is not named', () => {
  // The coin screen does not know the curve address; only the radar's stream does.
  const fz = R.forensicsFromChain({ sigs: SIGS, txs: launchTxs(MINT), mint: MINT, supply: 1e9 });
  assert.equal(fz.dev, DEV, 'the developer is the creation transaction\'s fee payer');
  assert.ok(close(fz.bundlePct, 2), `bundles ${fz.bundlePct}`);
  assert.ok(close(fz.sniperPct, 1), `snipers ${fz.sniperPct}`);
  assert.ok(close(fz.devBoughtPct, 3.4));
  assert.equal(fz.bundlers, 1);
});

test('a Mayhem coin: the agent\'s billion is not a bundle, and shares use the public billion', () => {
  const fz = R.forensicsFromChain({ sigs: SIGS, txs: launchTxs(MINT, [[AGENT, 1e9]]), mint: MINT, curve: CURVE, supply: 2e9 });
  assert.equal(fz.mayhem, true);
  assert.ok(close(fz.bundlePct, 2), `bundles ${fz.bundlePct}`);
  assert.ok(close(fz.sniperPct, 1));
  const flags = R.scoreLaunch(launchOf(fz), { now: NOW }).flags;
  assert.ok(flags.some((f) => f.level === 'warn' && f.text.includes('Mayhem')), 'the user is told it is a Mayhem coin');
  assert.ok(!flags.some((f) => f.text.includes('مجمّعة')), 'no bundle flag from the agent');
});

test('a token from elsewhere is measured against its own supply', () => {
  const one = R.forensicsFromChain({ sigs: SIGS, txs: launchTxs(OTHER_MINT), mint: OTHER_MINT, curve: CURVE, supply: 1e9 });
  const two = R.forensicsFromChain({ sigs: SIGS, txs: launchTxs(OTHER_MINT), mint: OTHER_MINT, curve: CURVE, supply: 2e9 });
  assert.equal(two.mayhem, false, 'only a pump.fun address can be a Mayhem coin');
  assert.ok(close(two.bundlePct, one.bundlePct / 2));
  assert.ok(close(two.sniperPct, one.sniperPct / 2));
});

test('a reading above 100% is refused, not used', () => {
  const txs = launchTxs(MINT);
  txs.bundle = tx(BUNDLER, [], [bal(MINT, BUNDLER, 1.5e9)]);
  const fz = R.forensicsFromChain({ sigs: SIGS, txs, mint: MINT, curve: CURVE, supply: 1e9 });
  assert.equal(fz.implausible, true);
  assert.match(fz.error, /غير منطقية/);
  const r = R.scoreLaunch(launchOf(fz), { now: NOW });
  assert.ok(!r.flags.some((f) => f.text.includes('مجمّعة')), 'no bundle flag from a refused reading');
  assert.equal(R.checklist(launchOf(fz)).find((x) => x.text.includes('المجمّعة')).ok, null);
});

test('a whale wallet counts in the top 10, a pool does not', () => {
  const largest = [{ address: 'whaleAta', amount: 400e6 }, { address: 'poolAta', amount: 300e6 }, { address: 'holderAta', amount: 50e6 }];
  const owners = { whaleAta: WHALE, poolAta: POOL, holderAta: HOLDER };
  const base = { sigs: SIGS, txs: launchTxs(MINT), mint: MINT, curve: CURVE, largest, migrated: true, supply: 1e9 };
  const known = R.forensicsFromChain({ ...base, owners });
  assert.ok(close(known.top10Pct, 45), `top 10 ${known.top10Pct}`);
  assert.equal(known.excludedPool, true);
  // With no owner known, the largest account over 15% is still taken to be the pool.
  const blind = R.forensicsFromChain({ ...base, owners: {} });
  assert.ok(close(blind.top10Pct, 35), `top 10 ${blind.top10Pct}`);
});

test('a launch that takes a famous coin\'s ticker is flagged as a copy', () => {
  const flagged = R.scoreLaunch({ ...launchOf(null), symbol: 'SOL', name: '$HOPPY' }, { now: NOW });
  const copy = flagged.flags.find((f) => f.text.includes('رمز عملة معروفة'));
  assert.ok(copy, 'the copy is named');
  assert.equal(copy.level, 'warn');
  assert.deepEqual(copy.rule, R.RULES.copycat, 'the rule and its videos are cited');
  const own = R.scoreLaunch({ ...launchOf(null), symbol: 'SOLCAT', name: 'Sol Cat' }, { now: NOW });
  assert.ok(!own.flags.some((f) => f.text.includes('رمز عملة معروفة')), 'a ticker that only contains SOL is its own');
  assert.equal(own.score - flagged.score, 15);
});

const reply = (status, data) => new Response(typeof data === 'string' ? data : JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

test('the public endpoints fall back to each other, with a clear message when all refuse', async () => {
  const seen = [];
  try {
    C.resetRpcPreference();
    setFetch(async (url, init) => {
      seen.push(new URL(url).hostname);
      if (url.includes('api.mainnet-beta.solana.com')) return reply(403, 'forbidden');
      return reply(200, { jsonrpc: '2.0', id: JSON.parse(init.body).id, result: 42 });
    });
    const rpc = C.rpcClient();
    assert.equal(await rpc('getSlot', []), 42);
    assert.equal(await rpc('getSlot', []), 42);
    assert.deepEqual(seen, ['api.mainnet-beta.solana.com', 'solana-rpc.publicnode.com', 'solana-rpc.publicnode.com'], 'the endpoint that answered is kept');

    C.resetRpcPreference();
    setFetch(async () => reply(403, 'forbidden'));
    await assert.rejects(C.rpcClient()('getSlot', []), (e) => /رفضت الطلب/.test(e.message) && /مفاتيح اختيارية/.test(e.message));
    await assert.rejects(C.rpcClient('https://my-rpc.example/?api-key=x')('getSlot', []), /رابط RPC الخاص رفض الطلب/);

    // A node that answers with a JSON-RPC error is not skipped: the request itself failed.
    C.resetRpcPreference();
    seen.length = 0;
    setFetch(async (url, init) => {
      seen.push(new URL(url).hostname);
      return reply(200, { jsonrpc: '2.0', id: JSON.parse(init.body).id, error: { code: -32602, message: 'bad params' } });
    });
    await assert.rejects(C.rpcClient()('getSlot', []), /RPC getSlot: bad params/);
    assert.deepEqual(seen, ['api.mainnet-beta.solana.com']);
  } finally {
    C.resetRpcPreference();
  }
});
