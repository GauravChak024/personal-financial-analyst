// Test helpers for tax tests.
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT } from '../src/config.js';
import { validatePack } from '../src/tax/pack-schema.js';

export const FIXTURE_RULES = join(ROOT, 'server', 'test', 'fixtures', 'rules');
export const REAL_RULES = join(ROOT, 'rules');

export const fixtureJson = (year) => JSON.parse(readFileSync(join(FIXTURE_RULES, `${year}.json`), 'utf8'));

/** A validated fixture pack (throws if the fixture itself is broken). */
export function fixturePack(year = '2025-26') {
  const v = validatePack(fixtureJson(year), year);
  if (!v.ok) throw new Error(`fixture ${year} invalid: ${v.problems.join('; ')}`);
  return v.pack;
}

/** A fresh temp folder holding copies of the fixture packs (tests may edit them). */
export function tempRulesDir(years = ['2024-25', '2025-26']) {
  const dir = mkdtempSync(join(tmpdir(), 'pfa-rules-'));
  for (const y of years) copyFileSync(join(FIXTURE_RULES, `${y}.json`), join(dir, `${y}.json`));
  return dir;
}

/** The real packs' tax years. */
export const realPackYears = () => (existsSync(REAL_RULES) ? readdirSync(REAL_RULES) : [])
  .map((f) => /^(\d{4}-\d{2})\.json$/.exec(f)?.[1]).filter(Boolean);

// ── a running app for the API tests ─────────────────────────────────────────
import { mkdtempSync as mkdtemp } from 'node:fs';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db/index.js';
import { memorySecrets } from '../src/secrets.js';

/** Start the app on a free port with fixture packs (copied; or rulesDir), temp uploads and the given invest worker. */
export async function startTaxApp({ investWorker, years, rulesDir } = {}) {
  const cfg = structuredClone(loadConfig());
  cfg.import = { uploadsDir: mkdtemp(join(tmpdir(), 'pfa-tax-')) };
  cfg.tax = { rulesDir: rulesDir ?? tempRulesDir(years) };
  const db = openDb(':memory:');
  const app = createApp({ db, secrets: memorySecrets(), cfg, worker: investWorker });
  const server = await new Promise((res) => { const s = app.listen(0, '127.0.0.1', () => res(s)); });
  cfg.app.port = server.address().port;   // the local-only guard checks the Host header against it
  const base = `http://127.0.0.1:${cfg.app.port}`;
  const api = async (path, { method = 'GET', body } = {}) => {
    const r = await fetch(base + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: r.status === 204 ? null : await r.json() };
  };
  const upload = async (name, content, kind) => {
    const fd = new FormData();
    if (kind) fd.append('kind', kind);
    fd.append('file', new Blob([content]), name);
    const r = await fetch(`${base}/api/investments/import`, { method: 'POST', body: fd });
    return { status: r.status, body: await r.json() };
  };
  return { db, cfg, base, api, upload, close: () => server.close() };
}

/** Bank transactions for the tax tests: rows of [date, rupees (signed), narration, category name | null]. */
export function seedLedger(db, rows) {
  const t = '2026-04-01T00:00:00.000Z';
  const acc = Number(db.prepare(`INSERT INTO accounts (bank, type, nickname, last4, created_at, updated_at) VALUES ('HDFC','savings','Main','1111',?,?)`).run(t, t).lastInsertRowid);
  const imp = Number(db.prepare(`INSERT INTO imports (account_id, file_hash, status, created_at) VALUES (?, 'h-tax', 'committed', ?)`).run(acc, t).lastInsertRowid);
  const cat = db.prepare('SELECT id FROM categories WHERE name = ?');
  const ins = db.prepare(`INSERT INTO transactions (account_id, import_id, date, amount_paise, narration, txn_hash, category_id, created_at)
    VALUES (?,?,?,?,?,?,?,?)`);
  return rows.map(([date, rupees, narration, category], i) =>
    Number(ins.run(acc, imp, date, Math.round(rupees * 100), narration, `tax-${i}`, category ? cat.get(category).id : null, t).lastInsertRowid));
}
