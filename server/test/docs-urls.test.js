// POST /api/urls fetches (real guard and fetcher over a fake transport), stores and ingests.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createUrlFetcher } from '../src/docs/url-fetch.js';
import { fakeWeb, html, startDocsApp } from './docs-fixtures.js';

let app, web;
before(async () => {
  web = fakeWeb({
    dns: { 'intranet.example.com': ['192.168.1.20'] },
    pages: {
      'https://tax.example.com/80c': html('Section 80C FAQ'),
      'https://tax.example.com/circular.pdf': { status: 200, headers: { 'content-type': 'application/pdf' }, body: '%PDF-1.7 circular' },
      'https://tax.example.com/old': { status: 301, headers: { location: 'https://intranet.example.com/' } },
      'https://tax.example.com/logo.png': { status: 200, headers: { 'content-type': 'image/png' }, body: 'png' },
    },
  });
  app = await startDocsApp({ fetcher: createUrlFetcher({ lookup: web.lookup, hop: web.hop }) });
});
after(() => app.close());

const addUrl = (body) => app.api('/api/urls', { method: 'POST', body });
const count = () => app.db.prepare('SELECT COUNT(*) n FROM documents').get().n;

test('a URL is fetched, stored and ingested; the page title becomes the document title', async () => {
  const r = await addUrl({ url: 'https://tax.example.com/80c', collection: 'tax-rules', doc_type: 'faq', tax_year: '2025-26', watch: true });
  assert.equal(r.status, 202, JSON.stringify(r.body));
  const d = r.body.document;
  assert.deepEqual([d.title, d.collection, d.mime, d.source_url, d.watched, d.status, d.file_name], ['Section 80C FAQ', 'tax-rules', 'text/html',
    'https://tax.example.com/80c', true, 'queued', null]);
  assert.ok(d.last_checked_at);
  await app.idle();
  const ingest = app.worker.calls.filter((c) => c.method === 'ingest').at(-1);
  assert.deepEqual([ingest.source_url, ingest.collection, ingest.tax_year], ['https://tax.example.com/80c', 'tax-rules', '2025-26']);
  assert.match(readFileSync(ingest.path, 'utf8'), /Section 80C allows/);
  assert.equal((await app.api(`/api/documents/${d.id}`)).body.status, 'ready');

  const pdf = await addUrl({ url: 'https://tax.example.com/circular.pdf', doc_type: 'circular', title: 'Circular 3/2026' });
  assert.deepEqual([pdf.status, pdf.body.document.collection, pdf.body.document.mime, pdf.body.document.title, pdf.body.document.watched],
    [202, 'web-cache', 'application/pdf', 'Circular 3/2026', false]);
  await app.idle();
});

test('refused URLs (SSRF and friends) answer 4xx at once and store nothing', async () => {
  const before = count();
  const hopsBefore = web.hops.length;
  const cases = [
    ['http://tax.example.com/80c', 'url_refused'], ['https://localhost/', 'url_refused'], ['https://127.0.0.1/', 'url_refused'],
    ['https://[::1]/', 'url_refused'], ['https://169.254.169.254/latest/meta-data/', 'url_refused'], ['https://10.0.0.1/', 'url_refused'],
    ['https://intranet.example.com/', 'url_refused'], ['https://user:pw@tax.example.com/', 'url_refused'],
    ['https://tax.example.com:8443/', 'url_refused'], ['file:///C:/Windows/win.ini', 'url_refused'],
  ];
  for (const [url, code] of cases) {
    const r = await addUrl({ url });
    assert.deepEqual([r.status, r.body.code], [400, code], url);
  }
  assert.equal(web.hops.length, hopsBefore, 'none of these reached the transport');
  const redirected = await addUrl({ url: 'https://tax.example.com/old' });
  assert.deepEqual([redirected.status, redirected.body.code], [400, 'url_refused']);
  assert.match(redirected.body.error, /intranet\.example\.com resolves to 192\.168\.1\.20/);
  const png = await addUrl({ url: 'https://tax.example.com/logo.png' });
  assert.deepEqual([png.status, png.body.code], [415, 'unsupported_type']);
  const missing = await addUrl({ url: 'https://tax.example.com/nothing' });
  assert.deepEqual([missing.status, missing.body.code], [502, 'fetch_failed']);
  assert.equal(count(), before);

  assert.equal((await addUrl({ url: 'https://tax.example.com/80c', collection: 'personal' })).status, 400);
  assert.equal((await addUrl({})).status, 400);
  const dup = await addUrl({ url: 'https://tax.example.com/80c', collection: 'tax-rules', doc_type: 'faq' });
  assert.deepEqual([dup.status, dup.body.code], [409, 'already_added']);
});

test('daily re-check: unchanged → nothing to do; changed → new file and a fresh ingest; failure keeps the copy', async () => {
  const doc = (await app.api('/api/documents?collection=tax-rules')).body.rows.find((d) => d.source_url === 'https://tax.example.com/80c');
  const sched = app.docs.scheduler;
  const ingests = () => app.worker.calls.filter((c) => c.method === 'ingest' && c.document_id === doc.id).length;
  const n0 = ingests();
  assert.equal(sched.queueRechecks().length, 0, 'checked just now: not due');

  const age = () => app.db.prepare(`UPDATE documents SET last_checked_at = '2026-01-01T00:00:00Z' WHERE id = ?`).run(doc.id);
  age();
  const queued = sched.queueRechecks();
  assert.deepEqual(queued.map((j) => [j.type, j.document_id]), [['recheck_url', doc.id]]);
  assert.equal(sched.queueRechecks().length, 0, 'not queued twice');
  await app.idle();
  let job = app.docs.documents.jobs({ documentId: doc.id, type: 'recheck_url' })[0];
  assert.deepEqual([job.status, job.result, ingests()], ['done', { changed: false }, n0]);

  const oldPath = app.db.prepare('SELECT file_path FROM documents WHERE id = ?').get(doc.id).file_path;
  web.pages['https://tax.example.com/80c'] = html('Section 80C FAQ', 'Updated: the limit stays 1.5 lakh; new examples added.');
  age();
  sched.queueRechecks();
  await app.idle();
  job = app.docs.documents.jobs({ documentId: doc.id, type: 'recheck_url' })[0];
  assert.equal(job.result.changed, true);
  const d = app.db.prepare('SELECT file_path, status FROM documents WHERE id = ?').get(doc.id);
  assert.deepEqual([d.status, ingests(), existsSync(oldPath)], ['ready', n0 + 1, false]);
  assert.match(readFileSync(d.file_path, 'utf8'), /new examples added/);

  web.pages['https://tax.example.com/80c'] = { status: 503, body: 'down' };
  age();
  sched.queueRechecks();
  await app.idle();
  const after = (await app.api(`/api/documents/${doc.id}`)).body;
  assert.deepEqual([after.status, after.error_code, ingests()], ['ready', 'fetch_failed', n0 + 1]);
  assert.match(after.error, /last re-check failed: the site answered HTTP 503/);
  assert.ok(existsSync(d.file_path), 'the indexed copy stays');
});
