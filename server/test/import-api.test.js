// Importing over the HTTP API, with a fake worker.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkerError } from '../src/lib/errors.js';
import { openDb } from '../src/db/index.js';
import { memorySecrets } from '../src/secrets.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { answers, fakeWorker, fileBytes, FILES, STATEMENTS, syntheticReady, truth, truthFor } from './import-fixtures.js';

const skip = syntheticReady();
let server, base, db, worker, cfg;
const acct = {};

before(async () => {
  cfg = structuredClone(loadConfig());
  cfg.import = { uploadsDir: mkdtempSync(join(tmpdir(), 'pfa-uploads-')) };
  db = openDb(':memory:');
  worker = fakeWorker();
  const app = createApp({ db, secrets: memorySecrets(), cfg, worker });
  server = await new Promise((res) => { const s = app.listen(0, '127.0.0.1', () => res(s)); });
  cfg.app.port = server.address().port;
  base = `http://127.0.0.1:${cfg.app.port}`;
});
after(() => server.close());

const api = async (path, { method = 'GET', body } = {}) => {
  const r = await fetch(base + path, { method, headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: r.status === 204 ? null : await r.json() };
};
const uploadBytes = async (accountId, name, bytes, password) => {
  const fd = new FormData();
  fd.append('account_id', String(accountId));
  if (password) fd.append('password', password);
  fd.append('file', new Blob([bytes]), name);
  const r = await fetch(`${base}/api/imports`, { method: 'POST', body: fd });
  return { status: r.status, body: await r.json() };
};
const upload = (key, accountKey) => uploadBytes(acct[accountKey], FILES[key], fileBytes(key));
const count = (sql, ...p) => db.prepare(sql).get(...p).n;

test('accounts: create, validate, update, list', async () => {
  for (const [k, bank, type, nickname, last4] of [['hdfc', 'HDFC', 'savings', 'HDFC salary', '4821'],
    ['sbi', 'SBI', 'savings', 'SBI savings', '7730'], ['canara', 'Canara', 'savings', 'Canara', '1906'],
    ['cc', 'HDFC', 'credit_card', 'HDFC card', '4321']]) {
    const { status, body } = await api('/api/accounts', { method: 'POST', body: { bank, type, nickname, last4 } });
    assert.equal(status, 201);
    acct[k] = body.id;
  }
  assert.equal((await api('/api/accounts', { method: 'POST', body: { bank: 'X', type: 'savings', nickname: 'HDFC salary' } })).status, 400);
  assert.equal((await api('/api/accounts', { method: 'POST', body: { bank: 'X', type: 'loan', nickname: 'N' } })).status, 400);
  assert.equal((await api('/api/accounts', { method: 'POST', body: { bank: 'X', type: 'savings', nickname: 'N', last4: '12a4' } })).status, 400);
  const tmp = (await api('/api/accounts', { method: 'POST', body: { bank: 'X', type: 'savings', nickname: 'Temp' } })).body;
  assert.equal((await api(`/api/accounts/${tmp.id}`, { method: 'PUT', body: { nickname: 'Temp 2' } })).body.nickname, 'Temp 2');
  assert.equal((await api(`/api/accounts/${tmp.id}`, { method: 'DELETE' })).status, 204);
  assert.equal((await api('/api/accounts')).body.length, 4);
});

test('upload checks: account, file type, protected file asks for an open copy', async () => {
  assert.equal((await uploadBytes(999, 'a.csv', Buffer.from('x'))).status, 400);
  assert.equal((await uploadBytes(acct.hdfc, 'a.exe', Buffer.from('x'))).status, 400);
  worker.failNext = new WorkerError('this PDF is password-protected. Please upload an open copy …', 'password_protected', 422);
  const r = await uploadBytes(acct.hdfc, 'locked.pdf', Buffer.from('locked'), 'secret-pw');
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'password_protected');
  assert.match(r.body.error, /open copy/);
  assert.deepEqual(Object.keys(worker.calls.extract.at(-1)), ['path'], 'no password is ever sent to the worker');
  assert.equal(count('SELECT COUNT(*) AS n FROM imports'), 0, 'nothing recorded: the user uploads an open copy');
});

test('all five synthetic files: reconciled, overlap adds 0 rows, verified profile reused', { skip }, async () => {
  const a = await upload('hdfc1', 'hdfc');
  assert.equal(a.status, 201);
  assert.equal(a.body.status, 'committed', JSON.stringify(a.body.report?.reconcile));
  assert.equal(a.body.report.profile_source, 'llm');
  assert.equal(a.body.report.reconcile.ok, true);
  assert.equal(worker.calls.infer.length, 1);
  assert.equal(worker.calls.infer[0].llm.base_url, 'http://127.0.0.1:8090/v1', 'categorisation role provider');

  const b = await upload('hdfc2', 'hdfc');
  assert.equal(b.body.status, 'committed');
  assert.equal(b.body.report.profile_source, 'verified', 'second HDFC file reuses the verified profile');
  assert.equal(worker.calls.infer.length, 1, 'no LLM call for a verified layout');
  const october = truthFor('hdfc1').filter((t) => t.when.startsWith('2025-10')).length;
  assert.equal(b.body.rows_duplicate, october, 'the overlapping month is recognised');
  assert.equal(b.body.rows_added, truthFor('hdfc2').length - october);

  for (const [k, ac] of [['sbi', 'sbi'], ['canara', 'canara']]) {
    const r = await upload(k, ac);
    assert.equal(r.body.status, 'committed', `${k}: ${JSON.stringify(r.body.report?.reconcile?.failing?.slice(0, 2))}`);
    assert.equal(r.body.rows_added, truthFor(k).length);
  }

  // The card export has no balance: it waits for statement totals.
  const cc = await upload('cc', 'cc');
  assert.equal(cc.body.status, 'needs_review');
  assert.equal(cc.body.report.reconcile.method, 'none');
  const exp = truthFor('cc');
  const statement_totals = { debits_paise: exp.filter((t) => t.amount_paise < 0).reduce((s, t) => s - t.amount_paise, 0),
    credits_paise: exp.filter((t) => t.amount_paise > 0).reduce((s, t) => s + t.amount_paise, 0) };
  const wrong = await api(`/api/imports/${cc.body.id}/commit`, { method: 'POST',
    body: { statement_totals: { ...statement_totals, debits_paise: statement_totals.debits_paise + 100 } } });
  assert.equal(wrong.status, 400);
  assert.match(wrong.body.error, /debits off by ₹1\.00/);
  const ok = await api(`/api/imports/${cc.body.id}/commit`, { method: 'POST', body: { statement_totals } });
  assert.equal(ok.body.status, 'committed');
  assert.equal(ok.body.report.reconcile.method, 'totals');
  assert.equal(ok.body.rows_added, exp.length, 'the planted duplicate card charge is kept (both rows)');

  // Every truth row is in app.db exactly once.
  const rc = answers().row_counts;
  assert.equal(count('SELECT COUNT(*) AS n FROM transactions'), truth().length);
  for (const [k, n] of Object.entries({ hdfc: rc.hdfc, sbi: rc.sbi, canara: rc.canara, cc: rc.hdfc_cc })) {
    assert.equal(count('SELECT COUNT(*) AS n FROM transactions WHERE account_id = ?', acct[k]), n, k);
  }
});

test('transfers in app.db match the ground truth row for row', { skip }, () => {
  const ids = { hdfc: acct.hdfc, sbi: acct.sbi, canara: acct.canara, hdfc_cc: acct.cc };
  const q = db.prepare(`SELECT is_transfer, transfer_txn_id FROM transactions WHERE account_id = ? AND date = ?
    AND amount_paise = ? AND narration = ?`);
  const wrong = [];
  for (const t of truth()) {
    const rows = q.all(ids[t.account], t.when.slice(0, 10), t.amount_paise, t.narration);
    assert.ok(rows.length >= 1, `${t.txn_id} missing`);
    if (rows.some((r) => !!r.is_transfer !== t.is_transfer)) wrong.push(`${t.txn_id} ${t.narration}`);
  }
  assert.deepEqual(wrong, []);
  assert.equal(count('SELECT COUNT(*) AS n FROM transactions WHERE is_transfer = 1'), answers().transfer_txn_count);
  // Every transfer in the synthetic year has both legs imported, so every one is paired.
  assert.equal(count('SELECT COUNT(*) AS n FROM transactions WHERE is_transfer = 1 AND transfer_txn_id IS NULL'), 0);
});

test('re-import: the same file is refused, the same rows in a new file add 0', { skip }, async () => {
  const again = await upload('hdfc1', 'hdfc');
  assert.equal(again.status, 409);
  assert.equal(again.body.code, 'already_imported');
  const before = count('SELECT COUNT(*) AS n FROM transactions');
  const touched = Buffer.concat([fileBytes('hdfc2'), Buffer.from('\r\n')]);   // different bytes, same rows
  const r = await uploadBytes(acct.hdfc, 'hdfc_copy.csv', touched);
  assert.equal(r.body.status, 'committed');
  assert.equal(r.body.rows_added, 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM transactions'), before);
});

test('a failing gate waits for a note; the report points at the row', { skip }, async () => {
  // A new account so the tampered rows don't collide with the real Canara import.
  const { body: a } = await api('/api/accounts', { method: 'POST', body: { bank: 'Canara', type: 'savings', nickname: 'Canara test' } });
  const text = readFileSync(join(STATEMENTS, FILES.canara), 'utf8').replace('"20,314.00"', '"20,314.50"');
  const r = await uploadBytes(a.id, 'canara_tampered.csv', Buffer.from(text));
  assert.equal(r.body.status, 'needs_review');
  // A wrong printed balance shows twice: on its own row, and on the next row (checked from it).
  assert.deepEqual(r.body.report.reconcile.failing.map((f) => [f.line, f.diff_paise]), [[3, 50], [4, -50]]);
  assert.equal(count('SELECT COUNT(*) AS n FROM transactions WHERE account_id = ?', a.id), 0, 'nothing committed');
  assert.ok(!('staged' in r.body) && !('file_hash' in r.body), 'staged rows and hash stay server-side');

  const noNote = await api(`/api/imports/${r.body.id}/commit`, { method: 'POST', body: {} });
  assert.equal(noNote.status, 400);
  const withNote = await api(`/api/imports/${r.body.id}/commit`, { method: 'POST', body: { note: 'bank typo, checked the PDF' } });
  assert.equal(withNote.body.status, 'committed');
  assert.equal(withNote.body.override_note, 'bank typo, checked the PDF');
  const list = (await api('/api/imports')).body;
  const row = list.find((i) => i.id === r.body.id);
  assert.equal(row.reconcile_ok, false);
  assert.equal(row.failing_rows, 2);
  assert.equal((await api(`/api/imports/${r.body.id}/commit`, { method: 'POST', body: { note: 'x' } })).status, 400, 'already committed');
});

test('a file that names another account is held for a confirming note, even when it reconciles', { skip }, async () => {
  const text = readFileSync(join(STATEMENTS, FILES.hdfc1), 'utf8').replace('XXXXXXXX4821', 'XXXXXXXX9999');
  const { body: a } = await api('/api/accounts', { method: 'POST', body: { bank: 'HDFC', type: 'savings', nickname: 'Other HDFC', last4: '5555' } });
  const r = await uploadBytes(a.id, 'hdfc_other.csv', Buffer.from(text));
  assert.equal(r.body.status, 'needs_review');
  assert.equal(r.body.report.reconcile.ok, true);
  assert.match(r.body.report.warnings[0], /ending 9999/);
  assert.equal((await api(`/api/imports/${r.body.id}/commit`, { method: 'POST', body: {} })).status, 400);
  const ok = await api(`/api/imports/${r.body.id}/commit`, { method: 'POST', body: { note: 'joint account, right one' } });
  assert.equal(ok.body.status, 'committed');
});

test('a failure in the middle of a commit leaves no partial data', { skip }, async () => {
  const { body: a } = await api('/api/accounts', { method: 'POST', body: { bank: 'HDFC', type: 'credit_card', nickname: 'Card test' } });
  const r = await uploadBytes(a.id, 'cc_again.csv', Buffer.concat([fileBytes('cc'), Buffer.from('\r\n')]));
  assert.equal(r.body.status, 'needs_review');
  db.exec(`CREATE TRIGGER boom BEFORE INSERT ON transactions WHEN NEW.narration LIKE 'SPOTIFY%'
    BEGIN SELECT RAISE(ABORT, 'simulated failure'); END`);
  const res = await api(`/api/imports/${r.body.id}/commit`, { method: 'POST', body: { note: 'try' } });
  db.exec('DROP TRIGGER boom');
  assert.equal(res.status, 500);
  assert.equal(count('SELECT COUNT(*) AS n FROM transactions WHERE account_id = ?', a.id), 0);
  assert.equal((await api(`/api/imports/${r.body.id}`)).body.status, 'needs_review', 'still waiting, can be retried');
  const discarded = await api(`/api/imports/${r.body.id}/discard`, { method: 'POST' });
  assert.equal(discarded.body.status, 'discarded');
});

test('worker errors are recorded as failed imports; an aggregates-only provider is refused', { skip }, async () => {
  const { body: a } = await api('/api/accounts', { method: 'POST', body: { bank: 'Test', type: 'savings', nickname: 'Errors' } });
  worker.failNext = new WorkerError('no text layer: scanned PDF', 'scanned_pdf', 422);
  const r = await uploadBytes(a.id, 'scan.pdf', Buffer.from('%PDF-1.4 fake'));
  assert.equal(r.status, 201);
  assert.equal(r.body.status, 'failed');
  assert.equal(r.body.error_code, 'scanned_pdf');

  // A layout nobody has verified, with the categorisation role on a cloud provider limited to aggregates.
  const { body: cloud } = await api('/api/settings/providers', { method: 'POST', body: {
    name: 'Cloud', type: 'openai_compatible', base_url: 'https://api.example.com/v1', model: 'm' } });
  await api('/api/settings/roles/categorisation', { method: 'PUT', body: { provider_id: cloud.id, model: 'm' } });
  const text = 'Value Date,Details,Debit,Credit,Balance\n01/04/2025,X,1.00,,9.00\n';
  const inferCalls = worker.calls.infer.length;
  const refused = await uploadBytes(a.id, 'new_layout.csv', Buffer.from(text));
  assert.equal(refused.status, 400);
  assert.match(refused.body.error, /aggregates only/);
  assert.equal(worker.calls.infer.length, inferCalls, 'nothing was sent to the model');
});
