// The always-on watcher's settings from the environment and its messages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { radarSettings, radarMessage, sender } from '../monitor/live.mjs';

const ADDR = 'DevGd111111111111111111111111111111111111111';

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
