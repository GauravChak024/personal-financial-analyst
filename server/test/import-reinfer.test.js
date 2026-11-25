// "Read the layout again".
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkerError } from '../src/lib/errors.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db/index.js';
import { memorySecrets } from '../src/secrets.js';
import { fakeWorker, fileBytes, FILES, PROFILES, syntheticReady, truthFor } from './import-fixtures.js';

const skip = syntheticReady();
let server, base, db, worker, account;
const SWAPPED = { ...PROFILES.a, debit_column: PROFILES.a.credit_column, credit_column: PROFILES.a.debit_column };

before(async () => {
  const cfg = structuredClone(loadConfig());
  cfg.import = { uploadsDir: mkdtempSync(join(tmpdir(), 'pfa-reinfer-')) };
  cfg.categorisation = { ...cfg.categorisation, runAfterImport: false };
  db = openDb(':memory:');
  worker = fakeWorker();
  const infer = worker.inferLayout.bind(worker);
  worker.wrong = true;   // the model mixes up debit and credit until it is told so
  worker.inferLayout = async (req) => {
    const r = await infer(req);
    worker.rejected = req.rejected;
    return worker.wrong && !req.rejected ? { ...r, profile: structuredClone(SWAPPED) } : r;
  };
  server = await new Promise((res) => { const s = createApp({ db, secrets: memorySecrets(), cfg, worker }).listen(0, '127.0.0.1', () => res(s)); });
  cfg.app.port = server.address().port;
  base = `http://127.0.0.1:${cfg.app.port}/api`;
  account = (await api('POST', '/accounts', { bank: 'HDFC', type: 'savings', nickname: 'HDFC' })).body.id;
});
after(() => server.close());

const api = async (method, path, body) => {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
};
const upload = async (key) => {
  const fd = new FormData();
  fd.append('account_id', String(account));
  fd.append('file', new Blob([fileBytes(key)]), FILES[key]);
  return (await fetch(`${base}/imports`, { method: 'POST', body: fd })).json();
};

test('a wrong layout waits in review; read again, the file commits and the old import is discarded', { skip }, async () => {
  const first = await upload('hdfc1');
  assert.equal(first.status, 'needs_review');
  const again = await api('POST', `/imports/${first.id}/reinfer`);
  assert.equal(again.status, 201);
  assert.equal(again.body.status, 'committed');
  assert.notEqual(again.body.id, first.id);
  assert.equal(again.body.rows_added, truthFor('hdfc1').length);
  assert.equal(worker.rejected.debit_column, SWAPPED.debit_column, 'the model was told which mapping was wrong');
  assert.equal((await api('GET', `/imports/${first.id}`)).body.status, 'discarded');
  assert.equal((await api('POST', `/imports/${again.body.id}/reinfer`)).status, 400, 'a committed import is not read again');
  assert.equal((await api('POST', '/imports/999/reinfer')).status, 404);
  assert.equal((await upload('hdfc2')).status, 'committed', 'the corrected layout is now the saved one');
});

test('a saved layout that stopped fitting is replaced by the new one; a failed reading keeps the import waiting', { skip }, async () => {
  const sql = `UPDATE layout_profiles SET profile_json = ?, verified = 1`;
  db.prepare(sql).run(JSON.stringify(SWAPPED));
  db.exec('DELETE FROM transactions; DELETE FROM imports;');
  const held = await upload('hdfc1');
  assert.deepEqual([held.status, held.report.profile_source], ['needs_review', 'verified']);
  worker.failNext = null;
  const infer = worker.inferLayout;
  worker.inferLayout = async () => { throw new WorkerError('the model is not running', 'llm_unavailable', 503); };
  const down = await api('POST', `/imports/${held.id}/reinfer`);
  assert.equal(down.body.status, 'failed');
  assert.equal((await api('GET', `/imports/${held.id}`)).body.status, 'needs_review');
  worker.inferLayout = infer;
  assert.equal((await api('POST', `/imports/${down.body.id}/reinfer`)).body.status, 'committed', 'a failed import can be read again too');
  const saved = JSON.parse(db.prepare('SELECT profile_json FROM layout_profiles').get().profile_json);
  assert.equal(saved.debit_column, PROFILES.a.debit_column);
});
