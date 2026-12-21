// The on-chain check of a busy launch. A promising launch often has thousands of
// trades by the time it is checked, too many to page back to its creation; so
// its first blocks are read a few seconds after it is created, while it still
// has few, and the later check uses that read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './mock-api.js';
import { setFetch, relaxLimits } from '../docs/js/data/http.js';
import { setSocketFactory } from '../docs/js/data/pumpportal.js';
import * as C from '../docs/js/data/chain.js';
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

// The mock, except that the newest page of the token's history is a full page of
// later trades: its creation is on the page before it.
function oneFullPage() {
  const base = globalThis.createMockFetch();
  const calls = [];
  setFetch(async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : null;
    if (body?.method !== 'getSignaturesForAddress' || body.params[0] !== good.mint) return base(url, init);
    calls.push(body.params);
    if (!body.params[1]?.before) return json({ jsonrpc: '2.0', id: body.id, result: Array.from({ length: 1000 }, (_, i) => ({ signature: `later-${i}`, slot: 5000 - i, err: null })) });
    return base(url, init);
  });
  return calls;
}

// The mock, except that the node fails the first `fails` reads of the token's
// history; `reads` records each read.
function failingReads(fails) {
  const base = globalThis.createMockFetch();
  const reads = [];
  let left = fails;
  setFetch(async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : null;
    if (body?.method === 'getSignaturesForAddress' && body.params[0] === good.mint) {
      reads.push(body.params);
      if (left > 0) {
        left -= 1;
        return json({ jsonrpc: '2.0', id: body.id, error: { code: -32005, message: 'node is behind' } });
      }
    }
    return base(url, init);
  });
  return reads;
}

test('an early read pages back to the creation when the token already has a full page of trades', async () => {
  const calls = oneFullPage();
  try {
    const r = await earlySignatures(good.mint, { creation: created, pages: 3 });
    assert.equal(r.complete, true, JSON.stringify(r).slice(0, 300));
    assert.equal(r.reason, 'ok');
    assert.ok(r.early.some((s) => s.signature === created), 'the creation is in the read');
    assert.ok(r.early.every((s) => s.slot <= 1003), 'later trades are not early');
    assert.equal(calls.length, 2, 'one page back');
    assert.equal(calls[1][1].before, 'later-999');
    assert.equal(calls[1][1].commitment, 'confirmed');
  } finally {
    setFetch(globalThis.createMockFetch());
  }
});

test('an early read stops after its pages and says why it did not reach the creation', async () => {
  const pages = busyChain();
  try {
    const r = await earlySignatures(good.mint, { creation: created, pages: 2 });
    assert.equal(r.complete, false);
    assert.equal(r.reason, 'busy');
    assert.equal(pages.length, 2, 'no more than its pages');
  } finally {
    setFetch(globalThis.createMockFetch());
  }
  recording();
  try {
    assert.equal((await earlySignatures(good.mint, { creation: 'someone-else-create' })).reason, 'missing');
    assert.equal((await earlySignatures(good.mint, { creation: created })).reason, 'ok');
  } finally {
    setFetch(globalThis.createMockFetch());
  }
});

test('the live radar reads a launch again once when the node fails, and counts how its reads went', async () => {
  const reads = failingReads(1);
  setSocketFactory((url) => new globalThis.MockWebSocket(url));
  // A threshold no launch reaches, so no check reads the history too.
  const radar = createRadar({ getSettings: () => ({ radarMinScore: 95, radarAlerts: false }), throttleMs: 5, earlyMs: 30, earlyRetryMs: 60 });
  radar.start();
  try {
    await sleep(600);
    const l = radar.get(good.mint);
    assert.ok(l.earlySigs?.length > 0, 'the second read reached the creation');
    assert.equal(reads.length, 2, 'read twice');
    assert.equal(l.early, 'ok');
    const e = radar.status().early;
    assert.ok(e.tried >= 1 && e.ok >= 1, JSON.stringify(e));
    assert.equal(e.failed, 0, JSON.stringify(e));
    assert.ok(e.ok + e.busy + e.missing + e.failed <= e.tried, JSON.stringify(e));
  } finally {
    radar.stop();
    setFetch(globalThis.createMockFetch());
  }
});

test('a launch whose early read fails twice is counted as failed and not read a third time', async () => {
  const reads = failingReads(5);
  setSocketFactory((url) => new globalThis.MockWebSocket(url));
  const radar = createRadar({ getSettings: () => ({ radarMinScore: 95, radarAlerts: false }), throttleMs: 5, earlyMs: 30, earlyRetryMs: 60 });
  radar.start();
  try {
    await sleep(600);
    const l = radar.get(good.mint);
    assert.equal(l.earlySigs, undefined);
    // A node that is behind is not the only node: each try asks both public endpoints.
    assert.equal(reads.length, 2 * C.PUBLIC_RPCS.length, 'one retry only');
    assert.equal(l.early, 'failed');
    assert.ok(radar.status().early.failed >= 1);
  } finally {
    radar.stop();
    setFetch(globalThis.createMockFetch());
  }
});

test('a launch already too busy for its early read is counted as busy and not read again', async () => {
  const pages = busyChain();
  setSocketFactory((url) => new globalThis.MockWebSocket(url));
  const radar = createRadar({ getSettings: () => ({ radarMinScore: 95, radarAlerts: false, forensicsPages: 2 }), throttleMs: 5, earlyMs: 30, earlyRetryMs: 60 });
  radar.start();
  try {
    await sleep(600);
    const l = radar.get(good.mint);
    assert.equal(l.early, 'busy');
    assert.equal(l.earlySigs, undefined);
    const e = radar.status().early;
    assert.equal(e.busy, e.tried, JSON.stringify(e));
    assert.equal(pages.length, 2 * e.tried, 'two pages per launch, no second read');
  } finally {
    radar.stop();
    setFetch(globalThis.createMockFetch());
  }
});
