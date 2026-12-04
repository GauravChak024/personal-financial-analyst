// A document from upload to ready.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { WorkerError } from '../src/lib/errors.js';
import { EMBED_MODEL, fakeDocsWorker, pdfBytes, startDocsApp } from './docs-fixtures.js';

let app, gate;
before(async () => {
  const worker = fakeDocsWorker({
    locked: new WorkerError('this PDF is password protected', 'password_protected', 400),
    slow: () => new Promise((resolve) => { gate = resolve; }),
  });
  app = await startDocsApp({ worker, rag: { maxUploadMb: 1 } });
});
after(() => app.close());

const ingests = () => app.worker.calls.filter((c) => c.method === 'ingest');
const fileOf = (id) => app.db.prepare('SELECT file_path FROM documents WHERE id = ?').get(id)?.file_path;

test('upload → 202 queued → the ingest job makes it ready with the worker counts', async () => {
  const { status, body } = await app.upload('Health Policy 2026.pdf', pdfBytes('policy'), { tax_year: '2025-26' });
  assert.equal(status, 202, JSON.stringify(body));
  assert.deepEqual([body.document.status, body.document.title, body.document.file_name, body.job.type], ['queued', 'Health Policy 2026', 'Health Policy 2026.pdf', 'ingest']);
  assert.equal(body.document.file_path, undefined, 'no local path to the browser');
  assert.equal(body.document.content_hash, undefined);
  await app.idle();

  const d = (await app.api(`/api/documents/${body.document.id}`)).body;
  assert.deepEqual([d.status, d.chunks, d.parents, d.tokens, d.pages, d.embed_model, d.job], ['ready', 4, 2, 1500, 3, EMBED_MODEL, null]);
  assert.deepEqual(d.jobs.map((j) => [j.type, j.status, j.progress]), [['ingest', 'done', 100]]);
  const call = ingests().at(-1);
  assert.deepEqual({ ...call, path: undefined, method: undefined }, { document_id: d.id, path: undefined, method: undefined, collection: 'personal',
    doc_type: 'policy', tax_year: '2025-26', title: 'Health Policy 2026', source_url: null });
  assert.ok(isAbsolute(call.path) && existsSync(call.path), 'the worker gets an absolute path to the stored file');
  assert.equal(call.path, join(app.cfg.import.uploadsDir, 'docs', call.path.split(/[\\/]/).at(-1)));
});

test('the same file twice in one collection → 409 naming the document; another collection is fine', async () => {
  const bytes = pdfBytes('agreement');
  const first = await app.upload('loan.pdf', bytes, { doc_type: 'agreement' });
  const again = await app.upload('loan-copy.pdf', bytes, { doc_type: 'agreement' });
  assert.deepEqual([again.status, again.body.code, again.body.document_id], [409, 'already_added', first.body.document.id]);
  const other = await app.upload('loan.pdf', bytes, { collection: 'tax-rules', doc_type: 'other' });
  assert.equal(other.status, 202);
  await app.idle();
});

test('file types and metadata are checked before anything is stored', async () => {
  const cases = [
    [['run.exe', Buffer.from('MZ')], 400, /PDF, HTML, TXT or Markdown/],
    [['fake.pdf', Buffer.from('not a pdf')], 400, /PDF, HTML/],
    [['page.html', pdfBytes('x')], 400, /PDF, HTML/],
    [['notes.txt', Buffer.alloc(0)], 400, /empty/],
    [['notes.txt', Buffer.from('a'), { collection: 'secrets' }], 400, /collection/],
    [['notes.txt', Buffer.from('a'), { doc_type: 'novel' }], 400, /doc_type/],
    [['notes.txt', Buffer.from('a'), { tax_year: '2025-27' }], 400, /tax_year/],
    [['big.txt', Buffer.alloc(1024 * 1024 + 1, 'a')], 413, /larger than 1 MB/],
  ];
  const before = app.db.prepare('SELECT COUNT(*) n FROM documents').get().n;
  for (const [[name, bytes, fields], code, msg] of cases) {
    const r = await app.upload(name, bytes, fields);
    assert.equal(r.status, code, name);
    assert.match(r.body.error, msg, name);
  }
  assert.equal(app.db.prepare('SELECT COUNT(*) n FROM documents').get().n, before);
  const md = await app.upload('faq.md', Buffer.from('# FAQ\nQ: a?\nA: b.'), { collection: 'tax-rules', doc_type: 'faq', title: '  CBDT  FAQ ' });
  assert.deepEqual([md.status, md.body.document.mime, md.body.document.title], [202, 'text/markdown', 'CBDT FAQ']);
  await app.idle();
});

test('a worker refusal fails the document at once; an outage retries twice, then fails; reingest recovers', async () => {
  const locked = await app.upload('locked.pdf', pdfBytes('locked'));
  await app.idle();
  const l = (await app.api(`/api/documents/${locked.body.document.id}`)).body;
  assert.deepEqual([l.status, l.error_code, l.jobs[0].attempts], ['failed', 'password_protected', 1]);

  app.worker.state.down = true;
  const n = ingests().length;
  const down = await app.upload('later.txt', Buffer.from('later'), { doc_type: 'other' });
  await app.idle();
  const d = (await app.api(`/api/documents/${down.body.document.id}`)).body;
  assert.deepEqual([ingests().length - n, d.status, d.error_code, d.jobs[0].status], [3, 'failed', 'worker_unavailable', 'failed']);

  app.worker.state.down = false;
  const re = await app.api(`/api/documents/${d.id}/reingest`, { method: 'POST' });
  assert.deepEqual([re.status, re.body.document.status, re.body.document.error], [202, 'queued', null]);
  await app.idle();
  assert.equal((await app.api(`/api/documents/${d.id}`)).body.status, 'ready');
  assert.equal((await app.api('/api/documents/9999/reingest', { method: 'POST' })).status, 404);
});

test('delete: the row goes at once, then the worker drops its chunks and the file is removed', async () => {
  const up = await app.upload('rent.txt', Buffer.from('rent agreement'), { doc_type: 'agreement' });
  await app.idle();
  const id = up.body.document.id;
  const path = fileOf(id);
  assert.ok(existsSync(path) && app.worker.index.has(id));
  const del = await app.api(`/api/documents/${id}`, { method: 'DELETE' });
  assert.deepEqual([del.status, del.body.job.type, del.body.job.payload.file_path], [202, 'delete', undefined]);
  assert.equal((await app.api(`/api/documents/${id}`)).status, 404);
  await app.idle();
  assert.ok(!app.worker.index.has(id) && !existsSync(path));
  const job = app.docs.documents.jobs({ documentId: id, type: 'delete' })[0];
  assert.deepEqual([job.status, job.result], ['done', { removed_chunks: 4 }]);
  assert.equal((await app.api(`/api/documents/${id}`, { method: 'DELETE' })).status, 404);
  assert.equal((await app.api('/api/documents/abc', { method: 'DELETE' })).status, 400);
});

test('removed while the worker is indexing it: nothing is left in the index or on disk', async () => {
  const up = await app.upload('slow.txt', Buffer.from('slow'), { doc_type: 'other' });
  const id = up.body.document.id;
  while (!gate) await new Promise((r) => setTimeout(r, 2));   // the ingest is inside the worker now
  const listed = (await app.api('/api/documents')).body.rows.find((d) => d.id === id);
  assert.deepEqual([listed.status, listed.job.type, listed.job.status], ['ingesting', 'ingest', 'running']);
  const path = fileOf(id);
  assert.equal((await app.api(`/api/documents/${id}`, { method: 'DELETE' })).status, 202);
  gate();
  await app.idle();
  assert.ok(!app.worker.index.has(id), 'the delete job ran after the ingest');
  assert.ok(!existsSync(path));
  const jobs = app.docs.documents.jobs({ documentId: id });
  assert.deepEqual(jobs.map((j) => [j.type, j.status]), [['delete', 'done'], ['ingest', 'done']]);
  assert.deepEqual(jobs[1].result, { skipped: 'document removed' });
});

test('list filters', async () => {
  const all = (await app.api('/api/documents')).body.rows;
  const taxRules = (await app.api('/api/documents?collection=tax-rules')).body.rows;
  assert.ok(all.length > taxRules.length && taxRules.length >= 1);
  assert.ok(taxRules.every((d) => d.collection === 'tax-rules'));
  assert.ok((await app.api('/api/documents?status=failed')).body.rows.every((d) => d.status === 'failed'));
});
