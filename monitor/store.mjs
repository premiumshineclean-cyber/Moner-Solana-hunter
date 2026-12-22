// Where the server keeps what it learns: a Railway volume when one is attached
// (RAILWAY_VOLUME_MOUNT_PATH, or /data), otherwise a folder next to the code,
// which a redeploy wipes. Files are written to a temporary name and renamed, so
// a restart in the middle of a write never leaves half a file.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, accessSync, constants } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

function writable(dir) {
  try { accessSync(dir, constants.W_OK); return true; } catch { return false; }
}

export function dataDir(env = process.env) {
  if (env.DATA_DIR) return { dir: resolve(env.DATA_DIR), persistent: true };
  const vol = env.RAILWAY_VOLUME_MOUNT_PATH || (existsSync('/data') ? '/data' : '');
  if (vol && writable(vol)) return { dir: resolve(vol), persistent: true };
  return { dir: resolve(here, '../.monitor-state'), persistent: false };
}

export function readJson(file, fallback = null) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return fallback; }
}

export function writeJson(file, value, mode = 0o666) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value), { mode });
  renameSync(tmp, file);
}
