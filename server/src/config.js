// Settings: config.example.json with config.json on top. No secrets in either.
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** data/ by default. PFA_DATA_DIR points a second instance at other data. */
export function dataDir(env = process.env) {
  return env.PFA_DATA_DIR ? resolve(ROOT, env.PFA_DATA_DIR) : join(ROOT, 'data');
}

/** PFA_PORT, PFA_DATA_DIR, PFA_WORKER_PORT, and PFA_TODAY, which fixes the date for an eval instance. */
export function applyEnv(cfg, env = process.env) {
  const port = (name) => {
    const n = Number(env[name]);
    if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`${name}: not a port: ${env[name]}`);
    return n;
  };
  if (env.PFA_PORT) cfg.app.port = port('PFA_PORT');
  if (env.PFA_WORKER_PORT) cfg.aiWorker = { ...cfg.aiWorker, port: port('PFA_WORKER_PORT') };
  if (env.PFA_DATA_DIR) cfg.import = { ...cfg.import, uploadsDir: join(dataDir(env), 'uploads') };
  if (env.PFA_TODAY) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(env.PFA_TODAY) || Number.isNaN(Date.parse(env.PFA_TODAY))) throw new Error(`PFA_TODAY: not a date: ${env.PFA_TODAY}`);
    cfg.app.today = env.PFA_TODAY;
  }
  return cfg;
}

export function loadConfig(root = ROOT) {
  const cfg = JSON.parse(readFileSync(join(root, 'config.example.json'), 'utf8'));
  const overridePath = join(root, 'config.json');
  if (existsSync(overridePath)) {
    const o = JSON.parse(readFileSync(overridePath, 'utf8'));
    const { servers, ...rest } = o;
    Object.assign(cfg.servers, servers ?? {});
    Object.assign(cfg, rest);
  }
  return cfg;
}
