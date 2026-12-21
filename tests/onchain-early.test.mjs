// The on-chain check of a busy launch. A promising launch often has thousands of
// trades by the time it is checked, too many to page back to its creation; so
// its first blocks are read a few seconds after it is created, while it still
// has few, and the later check uses that read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './mock-api.js';
import { setFetch, relaxLimits } from '../docs/js/data/http.js';
import { setSocketFactory } from '../docs/js/data/pumpportal.js';
import { launchForensics, earlySignatures } from '../docs/js/data/chain.js';
import { createRadar } from '../docs/js/engines/radarLive.js';
import { radarSettings } from '../monitor/live.mjs';

relaxLimits();
const good = globalThis.MOCK_LAUNCHES.find((x) => x.key === 'good');
const created = `${good.key}-create`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

// The mock, recording every RPC body.
function recording() {
  const base = globalThis.createMockFetch();
  const calls = [];
  setFetch(async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : null;
    if (body?.method) calls.push(body);
    return base(url, init);
  });
  return calls;
}

// The mock, except that the token's signature history answers like a token with
// thousands of trades: full pages of 1000 that never reach its creation.
function busyChain() {
  const base = globalThis.createMockFetch();
  const pages = [];
  setFetch(async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : null;
    if (body?.method !== 'getSignaturesForAddress') return base(url, init);
    const n = pages.length;
    pages.push(body.params);
    return json({ jsonrpc: '2.0', id: body.id, result: Array.from({ length: 1000 }, (_, i) => ({ signature: `busy${n}-${i}`, slot: 900_000 - n * 1000 - i, err: null })) });
  });
  return pages;
}

test('the first blocks of a young token: its creation slot and the next three, read at confirmed', async () => {
  const calls = recording();
  try {
    const r = await earlySignatures(good.mint, { creation: created });
    assert.equal(r.complete, true);
    assert.ok(r.early.some((s) => s.signature === created), 'the creation is in the read');
    assert.ok(r.early.every((s) => s.slot <= 1003), 'only the creation slot and the next three');
    assert.ok(r.early.some((s) => s.slot === 1002), 'the sniper block is kept');
    assert.equal(calls.find((c) => c.method === 'getSignaturesForAddress').params[1].commitment, 'confirmed');
    const other = await earlySignatures(good.mint, { creation: 'someone-else-create' });
    assert.equal(other.complete, false, 'a read that does not contain the creation did not reach it');
  } finally {
    setFetch(globalThis.createMockFetch());
  }
});

test('a token already too busy to reach its creation is not a complete read', async () => {
  busyChain();
  try {
    const r = await earlySignatures(good.mint, { creation: created });
    assert.equal(r.complete, false);
    assert.equal(r.early.length, 0);
    assert.equal((await earlySignatures(good.mint)).complete, false, 'a full page, creation unknown, did not reach it either');
  } finally {
    setFetch(globalThis.createMockFetch());
  }
});

test('the check of a busy token uses its early read instead of paging through every trade', async () => {
  recording();
  const { early } = await earlySignatures(good.mint, { creation: created });
  const pages = busyChain();
  try {
    const paged = await launchForensics(good.mint, { dev: good.dev, curve: good.curve, devBuyTokens: good.devBuy });
    assert.equal(paged.tooMany, true, 'without the early read a busy token cannot be checked');
    pages.length = 0;
    const read = await launchForensics(good.mint, { dev: good.dev, curve: good.curve, devBuyTokens: good.devBuy, earlySigs: early });
    assert.equal(read.tooMany, undefined, JSON.stringify(read));
    assert.equal(pages.length, 0, 'no paging');
    assert.ok(Math.abs(read.bundlePct - 2.5) < 1e-9, JSON.stringify(read));
    assert.ok(Math.abs(read.sniperPct - 2) < 1e-9);
    assert.equal(read.partial, false);
  } finally {
    setFetch(globalThis.createMockFetch());
  }
});

test('the live radar reads each launch\'s first blocks after a few seconds, and its check uses them', async () => {
  recording();
  setSocketFactory((url) => new globalThis.MockWebSocket(url));
  const radar = createRadar({ getSettings: () => ({ radarMinScore: 70, radarAlerts: false }), throttleMs: 5, earlyMs: 30 });
  radar.start();
  try {
    await sleep(500);
    const l = radar.get(good.mint);
    assert.ok(Array.isArray(l.earlySigs) && l.earlySigs.length > 0, 'first blocks read');
    while (l.forensics?.running) await sleep(10);
    busyChain();
    const fz = await radar.inspect(good.mint);
    assert.equal(fz.tooMany, undefined, JSON.stringify(fz));
    assert.ok(Math.abs(fz.bundlePct - 2.5) < 1e-9, JSON.stringify(fz));
  } finally {
    radar.stop();
    setFetch(globalThis.createMockFetch());
  }
});

test('how far back a check pages, and how many early trades it reads, are settings; the watcher reads further', async () => {
  busyChain();
  const radar = createRadar({ getSettings: () => ({ forensicsPages: 5 }), throttleMs: 5 });
  try {
    await radar.lookup(good.mint);
    const fz = await radar.inspect(good.mint);
    assert.equal(fz.tooMany, true);
    assert.equal(fz.txCount, 5000);
  } finally {
    radar.stop();
    setFetch(globalThis.createMockFetch());
  }
  const s = radarSettings({});
  assert.ok(s.forensicsPages > 3, 'the server pages further back than the phone');
  assert.ok(s.forensicsMaxTx > 20, 'and reads more early trades');
});
