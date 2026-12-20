// The app's one launch radar: settings from the phone's store, alerts through
// the in-app notifications, creator history kept on the phone.
import { db } from './store.js';
import { set } from './state.js';
import { notify } from './monitor.js';
import { createRadar } from './engines/radarLive.js';

const KEY = 'moner:radar:v1';

export const radar = createRadar({
  getSettings: () => db.settings,
  onChange: () => set({ radarAt: Date.now() }),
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
