// The evidence engine as the app and the monitor use it: saved settings,
// paused strategies, ticket and Telegram text, and the monitor's candle files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import './mock-api.js';
import { setFetch, relaxLimits } from '../docs/js/data/http.js';
import { migrateSettings, DEFAULT_SETTINGS, SETTINGS_VERSION, db } from '../docs/js/store.js';
import { currentPaused, strategyStatus } from '../docs/js/state.js';
import { evidenceLine, confidenceWord } from '../docs/js/ui/parts.js';
import { scanPerps } from '../docs/js/engines/perps.js';
import { perpMessage } from '../monitor/scan.mjs';
import { fileBackend, memoryBackend } from '../monitor/candleFiles.mjs';
import { setCandleBackend } from '../docs/js/data/candleStore.js';

relaxLimits();
setFetch(globalThis.createMockFetch());
setCandleBackend(null);

test('saved settings move to version 2 without losing choices', () => {
  const old = migrateSettings({ perpBars: 1000, riskPct: 2 });
  assert.equal(old.perpBars, 5000, 'the old default follows the new history length');
  assert.equal(old.riskPct, 2);
  assert.equal(old.settingsVersion, SETTINGS_VERSION);
  assert.equal(migrateSettings({ perpBars: 2000 }).perpBars, 2000, 'a different value is kept');
  assert.equal(migrateSettings({ perpBars: 1000, settingsVersion: 2 }).perpBars, 1000, 'set after the move: kept');
  assert.equal(migrateSettings(null).maxOpenRiskPct, 3);
});

test('settings shapes are checked and never share the defaults', () => {
  const s = migrateSettings({ strategyOverride: { a: 'on', b: 'maybe', c: 'off' }, radarKeywords: [' trump ', 3, '', 'ai'], trackedDevs: 'x' });
  assert.deepEqual(s.strategyOverride, { a: 'on', c: 'off' });
  assert.deepEqual(s.radarKeywords, ['trump', 'ai']);
  assert.deepEqual(s.trackedDevs, []);
  assert.deepEqual(migrateSettings({ strategyOverride: ['on'] }).strategyOverride, {});
  const fresh = migrateSettings(null);
  fresh.strategyOverride.x = 'off';
  fresh.radarKeywords.push('y');
  assert.deepEqual(DEFAULT_SETTINGS.strategyOverride, {});
  assert.deepEqual(DEFAULT_SETTINGS.radarKeywords, []);
});

test('20 losing paper trades pause a strategy until the user turns it on', () => {
  const saved = { paper: db.paper, ov: db.settings.strategyOverride };
  try {
    db.paper = Array.from({ length: 20 }, (_, k) => ({ id: `p${k}`, strategy: 'trend_pullback', status: 'closed', R: k % 3 ? -1 : 0.5 }));
    db.settings.strategyOverride = {};
    assert.ok(currentPaused().includes('trend_pullback'));
    assert.equal(strategyStatus().find((b) => b.id === 'trend_pullback').status, 'paused');
    db.settings.strategyOverride = { trend_pullback: 'on' };
    assert.ok(!currentPaused().includes('trend_pullback'));
    assert.equal(strategyStatus().find((b) => b.id === 'trend_pullback').status, 'forced');
    db.settings.strategyOverride = { squeeze_breakout: 'off' };
    assert.ok(currentPaused().includes('squeeze_breakout'), 'turned off by hand');
  } finally {
    db.paper = saved.paper;
    db.settings.strategyOverride = saved.ov;
  }
});

test('the evidence line names the pooled result, its confidence and the Bitcoin filter', () => {
  const e = { all: { n: 34, winRate: 45, expectancyR: 0.32, tStat: 2.4 }, pooled: { n: 179, expectancyR: 0.43 }, btcFiltered: true };
  const t = evidenceLine(e);
  assert.match(t, /34 صفقة/);
  assert.match(t, /179 صفقة/);
  assert.match(t, /قوي/);
  assert.match(t, /البيتكوين/);
  assert.equal(confidenceWord(0.4), 'ضعيف');
  assert.equal(confidenceWord(NaN), 'غير معروف');
  assert.doesNotMatch(evidenceLine({ all: { n: 3, winRate: 50, expectancyR: 0.1, tStat: 0.2 } }), /كل الأسواق/);
});

test('a Telegram signal message carries the pooled result and the one-bet warning', async () => {
  const scan = await scanPerps({ settings: { top: 8 } });
  const r = scan.results.find((x) => x.signal && x.plan);
  assert.ok(r, 'the mock data has a signal');
  r.cluster = { side: r.signal.side, members: [r.coin, 'ZZZ'], pick: 'ZZZ', corr: 0.9 };
  const text = perpMessage(r, 'https://app.example/');
  assert.match(text, /على كل الأسواق/);
  assert.match(text, /نفس رهان ZZZ/);
  assert.match(text, /ليست نصيحة مالية/);
});

test('candle files survive between runs and a partial write never replaces them', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'moner-candles-'));
  try {
    const a = fileBackend(join(dir, 'c'));
    await a.put('BTC:1h', { rows: [[1, 2]], complete: false, at: 5 });
    await a.put('k@PEPE/x:1h', { rows: [], complete: true, at: 6 });
    const b = fileBackend(join(dir, 'c'));
    assert.deepEqual(await b.get('BTC:1h'), { rows: [[1, 2]], complete: false, at: 5 });
    assert.equal((await b.get('k@PEPE/x:1h')).at, 6);
    assert.equal(await b.get('ETH:1h'), null);
    assert.ok(readdirSync(join(dir, 'c')).every((f) => !f.endsWith('.tmp')));
    const m = memoryBackend();
    await m.put('x', 1);
    assert.equal(await m.get('x'), 1);
    assert.equal(await m.get('y'), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
