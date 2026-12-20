// Candle history storage for the Node monitors, in the shape candleStore.js
// expects from a backend: get(key) → value or null, put(key, value).
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const safeName = (key) => `${String(key).replace(/[^A-Za-z0-9_.-]/g, '_')}.json`;

// One JSON file per market and timeframe. A write goes to a temporary file
// first, so a run stopped mid-write leaves the previous history intact.
export function fileBackend(dir) {
  mkdirSync(dir, { recursive: true });
  return {
    async get(key) {
      try { return JSON.parse(readFileSync(join(dir, safeName(key)), 'utf8')); } catch { return null; }
    },
    async put(key, value) {
      const file = join(dir, safeName(key));
      writeFileSync(`${file}.tmp`, JSON.stringify(value));
      renameSync(`${file}.tmp`, file);
    },
  };
}

// For the always-on watcher: history lives as long as the process.
export function memoryBackend() {
  const m = new Map();
  return {
    async get(key) { return m.has(key) ? m.get(key) : null; },
    async put(key, value) { m.set(key, value); },
  };
}
