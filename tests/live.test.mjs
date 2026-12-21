// The always-on watcher's settings from the environment and its messages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { radarSettings, radarMessage, sender, radarLine } from '../monitor/live.mjs';

const ADDR = 'DevGd111111111111111111111111111111111111111';

test('the radar health line counts launches, early reads, on-chain checks and safety screens', () => {
  const now = 1_800_000_000_000;
  const launches = [
    { seen: 'created', createdAt: now - 60_000, verdict: 'promising', earlySigs: [{ slot: 1 }], forensics: { bundlePct: 1, partial: false } },
    { seen: 'created', createdAt: now - 2 * 3_600_000, verdict: 'weak', forensics: { tooMany: true }, safety: { level: 'incomplete' } },
    { seen: 'migrated', createdAt: now - 60_000, verdict: 'watch', forensics: { partial: true }, safety: { error: 'down' } },
    { seen: 'created', createdAt: now - 30_000, verdict: 'weak', forensics: { running: true }, safety: { running: true } },
    { seen: 'created', createdAt: now - 10_000, verdict: 'weak', forensics: { error: 'down' } },
    { seen: 'migrated', createdAt: now - 5_000, verdict: 'promising', forensics: { tooMany: true }, safety: { level: 'passed' } },
  ];
  const early = { tried: 8, ok: 5, busy: 1, missing: 1, failed: 1 };
  const line = radarLine({ state: 'open', counts: { create: 41 }, early }, launches, now);
  assert.match(line, /^radar: open, 41 created since start, 3 in the last hour, 2 promising \(1 first seen graduating\), early reads ok 5 of 8 \(busy 1, missing 1, failed 1\);/);
  assert.match(line, /; checks 5 \(complete 1, partial 1, too many 2, failed 1\); safety screens 3 \(passed 1, caution 0, incomplete 1, avoid 0, failed 1\)$/);
});

test('radar settings come from the environment, checked', () => {
  const s = radarSettings({ RADAR_KEYWORDS: 'trump, ai agent ,,', RADAR_DEVS: `${ADDR} not-an-address`, RADAR_WALLETS: `${ADDR},${ADDR}`, RADAR_MIN_SCORE: '500', SOLANA_RPC_URL: 'https://rpc.example' }, { memes: { accountUsd: 2000 } });
  assert.deepEqual(s.radarKeywords, ['trump', 'ai agent']);
  assert.deepEqual(s.trackedDevs, [ADDR]);
  assert.equal(s.trackedWallets.length, 2);
  assert.equal(s.radarMinScore, 95, 'capped');
  assert.equal(s.rpcUrl, 'https://rpc.example');
  assert.equal(s.accountUsd, 2000);
  assert.equal(radarSettings({}).radarMinScore, 70);
});

test('a radar message links the launch and says it is not advice', () => {
  const t = radarMessage({ title: '🎯 GCAT', body: 'Good Cat', mint: ADDR }, 'https://app.example/');
  assert.match(t, /https:\/\/app\.example\/#\/launch\/DevGd/);
  assert.match(t, /ليست نصيحة مالية/);
  assert.match(radarMessage({ title: 'x', body: '', mint: ADDR }, ''), /dexscreener\.com\/solana\/DevGd/);
});

test('messages go out one at a time, in order', async () => {
  const sent = [];
  const saved = { t: process.env.TELEGRAM_BOT_TOKEN };
  process.env.TELEGRAM_BOT_TOKEN = 'test';
  try {
    const s = sender({ dry: false, url: '', chatState: {}, gapMs: 1, send: async (text) => { sent.push(text.split('\n')[0]); } });
    s.push({ title: 'one', body: '', mint: ADDR });
    s.push({ title: 'two', body: '', mint: ADDR });
    await s.flush();
    assert.deepEqual(sent, ['one', 'two']);
  } finally {
    if (saved.t === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = saved.t;
  }
});
