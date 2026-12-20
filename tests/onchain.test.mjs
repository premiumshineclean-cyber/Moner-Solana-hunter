// The on-chain check on any Solana token: its shares are measured against the
// token's own supply, and the meme screen merges them without replacing what
// another source reported.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './mock-api.js';
import { setFetch, relaxLimits } from '../docs/js/data/http.js';
import * as R from '../docs/js/engines/radar.js';
import { launchForensics } from '../docs/js/data/chain.js';
import { applyOnchain } from '../docs/js/engines/memes.js';

relaxLimits();
setFetch(globalThis.createMockFetch());
const good = globalThis.MOCK_LAUNCHES.find((x) => x.key === 'good');

test('the shares are measured against the token supply', async () => {
  const read = await launchForensics(good.mint, { dev: good.dev, curve: good.curve });
  const doubled = await launchForensics(good.mint, { dev: good.dev, curve: good.curve, supply: 2 * R.PUMP.supply });
  assert.ok(Math.abs(read.bundlePct - 2.5) < 1e-9, `bundles ${read.bundlePct}`);
  assert.ok(Math.abs(doubled.bundlePct - read.bundlePct / 2) < 1e-9);
  assert.ok(Math.abs(doubled.sniperPct - read.sniperPct / 2) < 1e-9);
});

test('on-chain values fill gaps and never replace another source', () => {
  const { input, sources } = applyOnchain(
    { bundled_pct: 4, top10_pct: 20 },
    { bundled_pct: 'trench', top10_pct: 'rugcheck' },
    { bundled_pct: 9, snipers_pct: 12.5, insiders_pct: NaN },
  );
  assert.equal(input.bundled_pct, 4);
  assert.equal(sources.bundled_pct, 'trench');
  assert.equal(input.snipers_pct, 12.5);
  assert.equal(sources.snipers_pct, 'onchain');
  assert.ok(!('insiders_pct' in input), 'a value the chain could not read is left out');
  const again = applyOnchain(input, sources, { snipers_pct: 7 });
  assert.equal(again.input.snipers_pct, 7, 'a newer on-chain reading replaces the older one');
  assert.equal(input.snipers_pct, 12.5, 'the inputs are not changed');
});
