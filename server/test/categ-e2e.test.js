// Categorisation with the real Python worker. Runs only when asked for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkerClient, workerBaseUrl } from '../src/worker/client.js';
import { openDb } from '../src/db/index.js';
import { memorySecrets } from '../src/secrets.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { fileBytes, FILES, syntheticReady, truth, truthFor } from './import-fixtures.js';

const HOLDOUT = '2026-03-01';

test('real worker: categorise the synthetic year, review, retrain, categorise the last month', { timeout: 3_600_000 }, async (t) => {
  const skip = process.env.PFA_E2E === '1' ? syntheticReady() : 'set PFA_E2E=1 to run against the real worker';
  if (skip) return t.skip(skip);
  const cfg = structuredClone(loadConfig());
  const baseUrl = process.env.PFA_WORKER_URL ?? workerBaseUrl(cfg);
  const worker = createWorkerClient({ baseUrl });
  try { await worker.health(); } catch (e) { return t.skip(`worker categoriser not reachable: ${e.message}`); }

  cfg.import = { uploadsDir: mkdtempSync(join(tmpdir(), 'pfa-categ-e2e-')) };
  // One explicit cold-start run (instead of one per import), so its LLM usage and time are measured as a whole.
  cfg.categorisation = { ...cfg.categorisation, runAfterImport: false };
  const db = openDb(':memory:');
  const app = createApp({ db, secrets: memorySecrets(), cfg, worker });
  const server = await new Promise((res) => { const s = app.listen(0, '127.0.0.1', () => res(s)); });
  cfg.app.port = server.address().port;
  const base = `http://127.0.0.1:${cfg.app.port}`;
  const api = async (path, { method = 'GET', body } = {}) => {
    const r = await fetch(base + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: r.status === 204 ? null : await r.json() };
  };
  /** Start a run and poll until it finishes (a cold start can outlast an HTTP request's header timeout). */
  const runAndWait = async (body = {}) => {
    const before = (await api('/api/categorise/status')).body.last_run?.finished_at ?? null;
    await api('/api/categorise/run', { method: 'POST', body });
    for (;;) {
      await new Promise((r) => setTimeout(r, 2000));
      const s = (await api('/api/categorise/status')).body;
      if (!s.running && s.last_run?.finished_at && s.last_run.finished_at !== before) return s.last_run;
    }
  };
  const timings = {}, report = {};
  const timed = async (name, fn) => { const s = Date.now(); const out = await fn(); timings[name] = Date.now() - s; t.diagnostic(`${name}: ${(timings[name] / 1000).toFixed(1)} s`); return out; };
  const truthOf = new Map(truth().map((x) => [`${x.when.slice(0, 10)}|${x.amount_paise}|${x.narration}`, x.category]));
  const rows = () => db.prepare('SELECT * FROM v_transactions').all().map((r) => ({ ...r, truth: truthOf.get(`${r.date}|${r.amount_paise}|${r.narration}`) }));
  const score = (list) => ({ n: list.length, right: list.filter((r) => r.category === r.truth).length,
    by_source: Object.fromEntries(['rule', 'model', 'llm', 'user', 'none'].map((s) => [s, list.filter((r) => (r.category_source ?? 'none') === s).length])),
    accepted: list.filter((r) => r.category && !r.needs_review).length,
    accepted_right: list.filter((r) => r.category && !r.needs_review && r.category === r.truth).length });

  try {
    // ── A: import everything; categorisation runs after each commit ─────────────────────────────────────
    const acct = {};
    for (const [k, bank, type, nickname, last4] of [['hdfc', 'HDFC', 'savings', 'HDFC', '4821'], ['sbi', 'SBI', 'savings', 'SBI', '7730'],
      ['canara', 'Canara', 'savings', 'Canara', '1906'], ['cc', 'HDFC', 'credit_card', 'Card', '4321']]) {
      acct[k] = (await api('/api/accounts', { method: 'POST', body: { bank, type, nickname, last4 } })).body.id;
    }
    const upload = async (key, a) => {
      const fd = new FormData();
      fd.append('account_id', String(acct[a]));
      fd.append('file', new Blob([fileBytes(key)]), FILES[key]);
      return (await fetch(`${base}/api/imports`, { method: 'POST', body: fd })).json();
    };
    await timed('A1 import 5 files (real extract + layout)', async () => {
      for (const [k, a] of [['hdfc1', 'hdfc'], ['hdfc2', 'hdfc'], ['sbi', 'sbi'], ['canara', 'canara']]) assert.equal((await upload(k, a)).status, 'committed', k);
      const cc = await upload('cc', 'cc');
      if (cc.status === 'needs_review') {
        const e = truthFor('cc');
        const statement_totals = { debits_paise: e.filter((x) => x.amount_paise < 0).reduce((s, x) => s - x.amount_paise, 0),
          credits_paise: e.filter((x) => x.amount_paise > 0).reduce((s, x) => s + x.amount_paise, 0) };
        assert.equal((await api(`/api/imports/${cc.id}/commit`, { method: 'POST', body: { statement_totals } })).body.status, 'committed');
      } else assert.equal(cc.status, 'committed');
    });
    const coldRun = await timed('A2 cold-start categorisation (LLM, no examples)', () => runAndWait());
    const all = rows();
    assert.equal(all.length, truth().length);
    assert.ok(all.filter((r) => r.is_transfer).every((r) => r.category === r.truth), 'stage 0 transfers exact');
    report.cold = { ...score(all.filter((r) => !r.is_transfer)), status: (await api('/api/categorise/status')).body.last_run, last_run: coldRun };
    t.diagnostic(`cold start (non-transfer): ${report.cold.right}/${report.cold.n} suggestions right; by source ${JSON.stringify(report.cold.by_source)}`);

    // ── B: review session: fix every row before the hold-out month, grouped by true category ─────────────
    const before = all.filter((r) => !r.is_transfer && r.date < HOLDOUT);
    const byCat = new Map();
    const catIds = new Map((await api('/api/categories')).body.map((c) => [c.name, c.id]));
    for (const r of before) byCat.set(r.truth, [...(byCat.get(r.truth) ?? []), r.id]);
    await timed('B review: bulk-fix rows before 2026-03', async () => {
      for (const [name, ids] of byCat) assert.equal((await api('/api/review/fix', { method: 'POST', body: { ids, category_id: catIds.get(name) } })).status, 200, name);
    });

    // ── C: retrain (waits for the background retrains the fixes triggered, then one more) ──────────────
    const train = await timed('C retrain (embeddings + FAISS + XGBoost)', async () => (await api('/api/categorise/train', { method: 'POST' })).body);
    assert.equal(train.ok, true, train.error);
    report.train = train;
    report.models = (await api('/api/categorise/models')).body;
    t.diagnostic(`train: ${JSON.stringify(train)}`);

    // ── D: the hold-out month again, from scratch, with the trained model and examples ──────────────────
    db.prepare(`UPDATE transactions SET category_id = NULL, category_source = NULL, confidence = NULL, reason = NULL,
      needs_review = 0, model_version = NULL WHERE date >= ? AND is_transfer = 0`).run(HOLDOUT);
    const hold = await timed('D categorise 2026-03 with the trained model', () => runAndWait());
    report.holdout = { ...score(rows().filter((r) => !r.is_transfer && r.date >= HOLDOUT)), last_run: hold };
    t.diagnostic(`hold-out month: ${report.holdout.right}/${report.holdout.n} right; accepted ${report.holdout.accepted} (${report.holdout.accepted_right} right); by source ${JSON.stringify(report.holdout.by_source)}`);
    assert.ok(report.holdout.right / report.holdout.n >= 0.8, 'at least 80% right on the hold-out month');
  } finally {
    report.timings_ms = timings;
    const out = process.env.PFA_E2E_REPORT;
    if (out) writeFileSync(out, JSON.stringify(report, null, 2));
    server.close();
  }
});
