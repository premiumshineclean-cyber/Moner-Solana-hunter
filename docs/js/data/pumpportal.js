// PumpPortal's free data stream: every new pump.fun token the moment it is
// created, and every token that graduates (migrates). PumpPortal asks for one
// WebSocket per client, so a new stream closes the previous one.
export const STREAM_URL = 'wss://pumpportal.fun/api/data';
export const SUBSCRIPTIONS = ['subscribeNewToken', 'subscribeMigration'];

const defaultFactory = (url) => new globalThis.WebSocket(url);
let factory = defaultFactory;
let active = null;

// Tests and the offline smoke run pass a mock socket class here.
export const setSocketFactory = (fn) => { factory = fn || defaultFactory; };

// onMessage(text) for every message; onStatus({ state, retry, wait, reason }).
// A connection that stays silent for `silentMs` is treated as dead: pump.fun
// never goes two minutes without a new token.
export function openStream({ onMessage, onStatus = () => {}, subscribe = SUBSCRIPTIONS, timers = globalThis, silentMs = 120_000 } = {}) {
  if (active) active.close();
  let ws = null;
  let stopped = false;
  let retry = 0;
  let timer = null;
  let since = 0;
  let openedAt = 0;
  let dialedAt = 0;
  const status = (state, extra = {}) => onStatus({ state, retry, ...extra });

  function schedule(reason) {
    if (stopped) return;
    const wait = Math.min(60_000, 2000 * 2 ** retry);
    retry += 1;
    status('waiting', { reason, wait, next: Date.now() + wait });
    timer = timers.setTimeout(connect, wait);
  }

  function connect() {
    timer = null;
    if (stopped) return;
    try {
      ws = factory(STREAM_URL);
    } catch (e) {
      ws = null;
      schedule(e?.message || 'تعذّر الاتصال');
      return;
    }
    dialedAt = Date.now();
    status('connecting');
    const sock = ws;
    sock.onopen = () => {
      if (sock !== ws) return;
      openedAt = Date.now();
      since = openedAt;
      for (const method of subscribe) sock.send(JSON.stringify({ method }));
      status('open');
    };
    sock.onmessage = (ev) => {
      if (sock !== ws) return;
      since = Date.now();
      onMessage(typeof ev.data === 'string' ? ev.data : String(ev.data));
    };
    sock.onerror = () => { /* onclose follows */ };
    sock.onclose = (ev) => {
      if (sock !== ws) return;
      ws = null;
      // Backing off starts over only after a connection that held: one the
      // server keeps closing right away must not be redialled every 2 seconds.
      if (openedAt && Date.now() - openedAt > 30_000) retry = 0;
      openedAt = 0;
      schedule(ev?.code ? `انقطع (${ev.code})` : 'انقطع');
    };
  }

  const watchdog = timers.setInterval(() => {
    const stuck = ws && ws.readyState === 0 && dialedAt && Date.now() - dialedAt > silentMs;
    const silent = ws && ws.readyState === 1 && since && Date.now() - since > silentMs;
    if (stuck || silent) {
      try { ws.close(); } catch { /* already closing */ }
    }
  }, Math.min(30_000, silentMs));

  connect();
  const handle = {
    close() {
      stopped = true;
      if (timer) timers.clearTimeout(timer);
      timers.clearInterval(watchdog);
      const sock = ws;
      ws = null;
      if (sock) { try { sock.close(); } catch { /* already closed */ } }
      if (active === handle) active = null;
      status('closed');
    },
  };
  active = handle;
  return handle;
}
