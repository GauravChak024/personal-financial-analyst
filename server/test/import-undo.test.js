// Undo a committed import: its rows go (labels with them), it shows as undone, and the same file imports again.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db/index.js';
import { memorySecrets } from '../src/secrets.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { fakeWorker, fileBytes, FILES, syntheticReady } from './import-fixtures.js';

const skip = syntheticReady();
let server, base, db;

before(async () => {
  const cfg = structuredClone(loadConfig());
  cfg.import = { uploadsDir: mkdtempSync(join(tmpdir(), 'pfa-uploads-')) };
  db = openDb(':memory:');
  const app = createApp({ db, secrets: memorySecrets(), cfg, worker: fakeWorker() });
  server = await new Promise((res) => { const s = app.listen(0, '127.0.0.1', () => res(s)); });
  cfg.app.port = server.address().port;
  base = `http://127.0.0.1:${cfg.app.port}`;
});
after(() => server.close());

const json = async (path, body) => {
  const r = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
};
const upload = async (accountId, key) => {
  const fd = new FormData();
  fd.append('account_id', String(accountId));
  fd.append('file', new Blob([fileBytes(key)]), FILES[key]);
  const r = await fetch(`${base}/api/imports`, { method: 'POST', body: fd });
  return { status: r.status, body: await r.json() };
};
const n = (sql, ...p) => db.prepare(sql).get(...p).n;

test('undo removes the rows, marks the import undone, and the file can be imported again', { skip }, async () => {
  const acct = (await json('/api/accounts', { bank: 'HDFC', type: 'savings', nickname: 'HDFC salary' })).body;
  const first = (await upload(acct.id, 'hdfc1')).body;
  assert.equal(first.status, 'committed');
  const rows = n('SELECT COUNT(*) AS n FROM transactions WHERE import_id = ?', first.id);
  assert.ok(rows > 0);

  const undone = await json(`/api/imports/${first.id}/undo`, { note: 'wrong account' });
  assert.equal(undone.status, 200);
  assert.equal(undone.body.rows_removed, rows);
  assert.equal(n('SELECT COUNT(*) AS n FROM transactions WHERE import_id = ?', first.id), 0);
  const listed = (await json('/api/imports')).body.find((i) => i.id === first.id);
  assert.equal(listed.status, 'discarded');
  assert.ok(listed.undone_at);

  assert.equal((await json(`/api/imports/${first.id}/undo`, {})).status, 400, 'an undone import cannot be undone twice');
  const again = (await upload(acct.id, 'hdfc1')).body;
  assert.equal(again.status, 'committed');
  assert.equal(again.rows_added, rows);
});
