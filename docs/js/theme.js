// The day and night look, set on <html> before anything is drawn. A plain
// script in the head: a module would run after the first paint and flash the
// other theme. The choice lives with the other settings ('auto' follows the phone).
(function (root) {
  const KEY = 'moner:v1';
  const MODES = ['auto', 'light', 'dark'];
  const media = root.matchMedia ? root.matchMedia('(prefers-color-scheme: light)') : null;
  const listeners = new Set();
  let mode = 'auto';
  try {
    const saved = JSON.parse(root.localStorage.getItem(KEY) || '{}')?.settings?.theme;
    if (MODES.includes(saved)) mode = saved;
  } catch (e) { /* first run, or storage is off: follow the phone */ }

  const resolved = () => (mode === 'auto' ? (media?.matches ? 'light' : 'dark') : mode);
  function paint() {
    const now = resolved();
    const el = root.document.documentElement;
    if (el.dataset.theme === now) return;
    el.dataset.theme = now;
    for (const fn of listeners) fn(now);
  }
  media?.addEventListener?.('change', paint);
  paint();

  root.monerTheme = {
    MODES,
    mode: () => mode,
    resolved,
    set(next) { mode = MODES.includes(next) ? next : 'auto'; paint(); },
    // Called with 'light' or 'dark' whenever what is on screen changes.
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}(globalThis));
