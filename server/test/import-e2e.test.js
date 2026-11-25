// The made-up statements through the real Python worker.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkerClient, workerBaseUrl } from '../src/worker/client.js';
import { openDb } from '../src/db/index.js';
import { memorySecrets } from '../src/secrets.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createImportRepo } from '../src/import/repo.js';
import { answers, fileBytes, FILES, LAYOUT_OF, PROFILES, STATEMENTS, syntheticReady, truth, truthFor } from './import-fixtures.js';

const cfg = structuredClone(loadConfig());
const worker = createWorkerClient({ baseUrl: process.env.PFA_WORKER_URL ?? workerBaseUrl(cfg) });
const reachable = async (fn) => { try { await fn(); return true; } catch { return false; } };

let skip = process.env.PFA_E2E === '1' ? syntheticReady() : 'set PFA_E2E=1 to run against the real worker';
let llmUp = false, server, base, db;
const acct = {};

before(async () => {
  if (skip) return;
  if (!(await reachable(() => worker.health()))) { skip = 'the AI worker is not reachable'; return; }
  const llmBase = `http://${cfg.llamaServer.host}:${cfg.servers.llm.port}`;
  llmUp = await reachable(async () => { const r = await fetch(`${llmBase}/health`, { signal: AbortSignal.timeout(3000) }); if (!r.ok) throw new Error(); });
  cfg.import = { uploadsDir: mkdtempSync(join(tmpdir(), 'pfa-e2e-')) };
  db = openDb(':memory:');
  if (!llmUp) {
    // Seed verified profiles under the real worker's fingerprints.
    const repo = createImportRepo(db);
    for (const key of ['hdfc1', 'sbi', 'canara', 'cc']) {
      const ex = await worker.extract({ path: join(STATEMENTS, FILES[key]).replace(/\\/g, '/') });
      repo.saveProfile(ex.sheets[0].fingerprint, PROFILES[LAYOUT_OF[key]], { verified: true });
    }
  }
  const app = createApp({ db, secrets: memorySecrets(), cfg, worker });
  server = await new Promise((res) => { const s = app.listen(0, '127.0.0.1', () => res(s)); });
  cfg.app.port = server.address().port;
  base = `http://127.0.0.1:${cfg.app.port}`;
});
after(() => server?.close());

const api = async (path, { method = 'GET', body } = {}) => {
  const r = await fetch(base + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
};
const upload = async (key, accountKey, bytes = fileBytes(key), name = FILES[key]) => {
  const fd = new FormData();
  fd.append('account_id', String(acct[accountKey]));
  fd.append('file', new Blob([bytes]), name);
  const r = await fetch(`${base}/api/imports`, { method: 'POST', body: fd });
  return { status: r.status, body: await r.json() };
};

test('real worker: all synthetic files 100% reconciled, transfers match, re-import adds 0', { timeout: 600_000 }, async (t) => {
  if (skip) return t.skip(skip);
  t.diagnostic(llmUp ? 'layouts inferred by the live LLM' : 'LLM not reachable: verified profiles seeded, /extract is real');
  for (const [k, bank, type, nickname, last4] of [['hdfc', 'HDFC', 'savings', 'HDFC salary', '4821'],
    ['sbi', 'SBI', 'savings', 'SBI savings', '7730'], ['canara', 'Canara', 'savings', 'Canara', '1906'],
    ['cc', 'HDFC', 'credit_card', 'HDFC card', '4321']]) {
    acct[k] = (await api('/api/accounts', { method: 'POST', body: { bank, type, nickname, last4 } })).body.id;
  }
  for (const [key, ac] of [['hdfc1', 'hdfc'], ['hdfc2', 'hdfc'], ['sbi', 'sbi'], ['canara', 'canara']]) {
    const r = await upload(key, ac);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.status, 'committed', `${key}: ${r.body.error ?? JSON.stringify(r.body.report?.reconcile?.failing?.slice(0, 3))}`);
    t.diagnostic(`${key}: ${r.body.rows_added} added, ${r.body.rows_duplicate} duplicate, profile ${r.body.report.profile_source}`);
  }
  const cc = await upload('cc', 'cc');
  assert.equal(cc.body.status, 'needs_review', cc.body.error);
  const exp = truthFor('cc');
  const statement_totals = { debits_paise: exp.filter((x) => x.amount_paise < 0).reduce((s, x) => s - x.amount_paise, 0),
    credits_paise: exp.filter((x) => x.amount_paise > 0).reduce((s, x) => s + x.amount_paise, 0) };
  assert.equal((await api(`/api/imports/${cc.body.id}/commit`, { method: 'POST', body: { statement_totals } })).body.status, 'committed');

  const n = (sql, ...p) => db.prepare(sql).get(...p).n;
  assert.equal(n('SELECT COUNT(*) AS n FROM transactions'), truth().length, 'every truth row once');
  assert.equal(n('SELECT COUNT(*) AS n FROM transactions WHERE is_transfer = 1'), answers().transfer_txn_count);

  const again = await upload('hdfc2', 'hdfc', Buffer.concat([fileBytes('hdfc2'), Buffer.from('\r\n')]), 'hdfc2_copy.csv');
  assert.equal(again.body.status, 'committed');
  assert.equal(again.body.rows_added, 0, 're-import adds 0 rows');
  assert.equal((await upload('hdfc1', 'hdfc')).status, 409, 'the same file is refused');
});
