// The on-chain check on any Solana token: its shares are measured against the
// token's own supply, and the meme screen merges them without replacing what
// another source reported.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './mock-api.js';
import { setFetch, relaxLimits } from '../docs/js/data/http.js';
import * as R from '../docs/js/engines/radar.js';
import { launchForensics } from '../docs/js/data/chain.js';
import { walletTokens } from '../docs/js/data/solana.js';
import { buildScreenInput } from '../docs/js/engines/memeSafety.js';

relaxLimits();
setFetch(globalThis.createMockFetch());
const good = globalThis.MOCK_LAUNCHES.find((x) => x.key === 'good');

// The mock, with one RPC method answered differently.
function withRpc(method, answer) {
  const base = globalThis.createMockFetch();
  setFetch(async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : null;
    if (body?.method !== method) return base(url, init);
    return new Response(JSON.stringify(answer(body)), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
}
const supplyOf = (ui) => (body) => ({ jsonrpc: '2.0', id: body.id, result: { context: { slot: 1 }, value: { amount: String(ui * 1e6), decimals: 6, uiAmount: ui, uiAmountString: String(ui) } } });

test('the shares are measured against the supply the chain reports', async () => {
  try {
    const read = await launchForensics(good.mint, { dev: good.dev, curve: good.curve });
    assert.ok(Math.abs(read.bundlePct - 2.5) < 1e-9, `bundles ${read.bundlePct}`);
    assert.equal(read.mayhem, false);
    // Mayhem Mode: 2e9 on the chain, while the radar passes 1e9. The chain wins,
    // and the shares are still measured against the public billion.
    withRpc('getTokenSupply', supplyOf(2e9));
    const mayhem = await launchForensics(good.mint, { dev: good.dev, curve: good.curve, supply: R.PUMP.supply });
    assert.equal(mayhem.mayhem, true, 'a 2e9 pump.fun supply is a Mayhem coin');
    assert.ok(Math.abs(mayhem.bundlePct - read.bundlePct) < 1e-9);
    // When the chain does not answer, the supply passed in is used.
    withRpc('getTokenSupply', (body) => ({ jsonrpc: '2.0', id: body.id, error: { code: -32000, message: 'down' } }));
    const fallback = await launchForensics(good.mint, { dev: good.dev, curve: good.curve, supply: 4e8 });
    assert.ok(Math.abs(fallback.bundlePct - read.bundlePct * 2.5) < 1e-9, `bundles ${fallback.bundlePct}`);
  } finally {
    setFetch(globalThis.createMockFetch());
  }
});

test('the wallet screen reads through the same RPC client', async () => {
  const w = await walletTokens(good.dev);
  assert.equal(w.sol, 1.5);
  assert.ok(Array.isArray(w.tokens) && w.tokens.length > 0);
});

test('on-chain values fill gaps, and of two bundle readings the larger is the risk', () => {
  const trench = (pct) => ({ total_holding_percentage: pct });
  const more = buildScreenInput({ trench: trench(4), onchain: { bundled: 9, snipers: 12.5 } });
  assert.equal(more.input.bundled_pct, 9, 'the chain saw more');
  assert.equal(more.sources.bundled_pct, 'onchain');
  assert.equal(more.input.snipers_pct, 12.5);
  assert.equal(more.sources.snipers_pct, 'onchain');
  const less = buildScreenInput({ trench: trench(9), onchain: { bundled: 4, snipers: NaN } });
  assert.equal(less.input.bundled_pct, 9, 'a smaller reading does not hide the larger');
  assert.equal(less.sources.bundled_pct, 'trench');
  assert.ok(!('snipers_pct' in less.input), 'a value the chain could not read is left out');
  assert.equal(buildScreenInput({ trench: trench(9), onchain: { bundled: 4 }, manual: { bundled_pct: 2 } }).input.bundled_pct, 2, 'what the user checked by hand stands');
});
