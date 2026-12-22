// Service worker: keeps the app shell offline and opens the right screen when
// a notification is tapped. Market data is never cached here (always live).
const VERSION = 'moner-2026-12-22-3';
const SHELL = [
  './',
  'index.html',
  'manifest.webmanifest',
  'css/app.css',
  'vendor/lightweight-charts.standalone.production.js',
  'fonts/plex-ar-400.woff2',
  'fonts/plex-ar-500.woff2',
  'fonts/plex-ar-600.woff2',
  'fonts/plex-lat-400.woff2',
  'fonts/plex-lat-500.woff2',
  'fonts/plex-lat-600.woff2',
  'fonts/readex-ar.woff2',
  'fonts/readex-lat.woff2',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/maskable-512.png',
  'icons/apple-touch-icon.png',
  'icons/favicon-32.png',
  'js/theme.js',
  'js/app.js',
  'js/state.js',
  'js/store.js',
  'js/monitor.js',
  'js/paperbook.js',
  'js/phonePicks.js',
  'js/data/http.js',
  'js/data/hyperliquid.js',
  'js/data/solana.js',
  'js/data/server.js',
  'js/views/hunt.js',
  'js/views/live.js',
  'js/views/trends.js',
  'js/data/candleStore.js',
  'js/data/chain.js',
  'js/data/pumpportal.js',
  'js/radarRuntime.js',
  'js/engines/memePlan.js',
  'js/engines/memeSafety.js',
  'js/engines/memes.js',
  'js/engines/perps.js',
  'js/engines/positions.js',
  'js/engines/paper.js',
  'js/engines/context.js',
  'js/engines/evidence.js',
  'js/engines/scoreboard.js',
  'js/engines/radar.js',
  'js/engines/radarLive.js',
  'js/engines/nextAction.js',
  'js/engines/leverage.js',
  'js/engines/spotPaper.js',
  'js/engines/launchLearn.js',
  'js/engines/narratives.js',
  'js/engines/picks.js',
  'js/engines/quality.js',
  'js/engines/facts.js',
  'js/engines/regime.js',
  'js/engines/score.js',
  'js/engines/judge.js',
  'js/engines/launchTrace.js',
  'js/engines/outcomes.js',
  'js/engines/early.js',
  'js/ta/backtest.js',
  'js/ta/indicators.js',
  'js/ta/mtf.js',
  'js/ta/risk.js',
  'js/ta/robust.js',
  'js/ta/strategies.js',
  'js/ta/structure.js',
  'js/ui/bus.js',
  'js/ui/chart.js',
  'js/ui/dom.js',
  'js/ui/format.js',
  'js/ui/judge.js',
  'js/ui/stats.js',
  'js/ui/parts.js',
  'js/views/alerts.js',
  'js/views/home.js',
  'js/views/meme.js',
  'js/views/memes.js',
  'js/views/more.js',
  'js/views/perp.js',
  'js/views/perps.js',
  'js/views/positions.js',
  'js/views/paper.js',
  'js/views/tools.js',
  'js/views/radar.js',
  'js/views/launch.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== VERSION) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

// App files: the network first, so a new version shows up on the next open,
// with the cached copy used when offline or when the network takes over 3.5 s.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // live market data goes straight to the network
  const network = fetch(req, { cache: 'no-cache' }).then(async (res) => {
    if (res.ok && res.type === 'basic') await (await caches.open(VERSION)).put(req, res.clone());
    return res;
  });
  event.waitUntil(network.catch(() => undefined));
  event.respondWith((async () => {
    const cached = await caches.match(req, { ignoreSearch: true });
    if (!cached) return network.catch(async () => (await caches.match('index.html')) || Response.error());
    const slow = new Promise((resolve) => { setTimeout(() => resolve(cached), 3500); });
    return Promise.race([network.catch(() => cached), slow]);
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = typeof event.notification.data?.url === 'string' && event.notification.data.url.startsWith('#/') ? event.notification.data.url : '#/';
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) {
      if ('focus' in c) {
        await c.focus();
        c.postMessage({ type: 'navigate', url: target });
        return;
      }
    }
    await self.clients.openWindow(`./${target}`);
  })());
});
