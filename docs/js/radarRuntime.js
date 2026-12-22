// The app's one launch radar: settings from the phone's store, alerts through
// the in-app notifications, creator history kept on the phone.
import { db } from './store.js';
import { set } from './state.js';
import { notify } from './monitor.js';
import { createRadar } from './engines/radarLive.js';
import { serverContext } from './data/server.js';
import { matchLaunch, launchKey } from './engines/narratives.js';

const KEY = 'moner:radar:v1';

// A new coin named after a story the world is talking about: the hot words come
// from the server, how many coins already took the name from this phone's radar.
let heard = [];
function onTrend(l) {
  const t = Date.now();
  const m = matchLaunch(l, serverContext().hot, heard, t);
  if (m?.boost > 0) l.trend = { term: m.term, boost: m.boost, sourceAr: m.sourceAr, sample: null, rank: m.rank };
  heard.push(launchKey(l, t));
  if (heard.length > 3000) heard = heard.slice(-2000);
}

export const radar = createRadar({
  getSettings: () => db.settings,
  onChange: () => set({ radarAt: Date.now() }),
  onLaunch: onTrend,
  onAlert: (a) => {
    Promise.resolve(notify({ title: a.title, body: a.body, level: a.level, tag: `radar-${a.mint}-${a.kind}`, url: a.url })).catch(() => {});
  },
  history: {
    load: () => {
      try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { return null; }
    },
    save: (h) => {
      try { localStorage.setItem(KEY, JSON.stringify(h)); } catch { /* storage full: history restarts */ }
    },
  },
});

// Runs while the app is open and the setting is on.
export function syncRadar() {
  if (db.settings.radarLive) radar.start();
  else radar.stop();
}

if (typeof window !== 'undefined') window.addEventListener('pagehide', () => radar.saveHistory());
