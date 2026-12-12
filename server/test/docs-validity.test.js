// Documents in force.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { todayIst } from '../src/lib/dates.js';
import { openDb } from '../src/db/index.js';
import { correctiveSearch } from '../src/docs/corrective.js';
import { leaveOut, validityOf } from '../src/docs/validity.js';
import { pdfBytes, startDocsApp } from './docs-fixtures.js';

const doc = (id, more = {}) => ({ id, valid_from: null, valid_until: null, tax_year: null, ...more });
const T = '2026-12-15';

test('validity: no dates = always active; the last day still counts', () => {
  assert.equal(validityOf(doc(1), T), 'active');
  assert.equal(validityOf(doc(1, { valid_until: T }), T), 'active');
  assert.equal(validityOf(doc(1, { valid_until: '2026-12-14' }), T), 'expired');
  assert.equal(validityOf(doc(1, { valid_from: '2027-01-01' }), T), 'upcoming');
});

test('what a search leaves out: expired today, but searched for the year it covered; a document asked for by id never', () => {
  const old = doc(1, { valid_from: '2024-04-01', valid_until: '2025-03-31' }), now = doc(2, { valid_from: '2025-04-01' });
  const out = (args) => leaveOut([old, now], args, { today: T }).outOfDate.map((d) => d.id);
  assert.deepEqual(out({}), [1]);
  assert.deepEqual(out({ as_of: '2024' }), [2]);
  assert.deepEqual(out({ as_of: '2025' }), [], 'both were valid at some time in 2025');
  assert.deepEqual(out({ as_of: '2025-03-31' }), [2]);
  assert.deepEqual(out({ document_ids: [1] }), []);
});

test('tax texts: this year first when it has any, every year when a year or a past date is named', () => {
  const docs = [doc(1, { tax_year: '2025-26' }), doc(2, { tax_year: '2026-27' }), doc(3)];
  const other = (list, args = {}, opts = {}) => leaveOut(list, args, { today: T, ...opts }).otherYears.map((d) => d.id);
  assert.deepEqual(other(docs), [1]);
  assert.deepEqual(other(docs, { tax_year: '2025-26' }), []);
  assert.deepEqual(other(docs, { as_of: '2025' }), []);
  assert.deepEqual(other(docs, {}, { allYears: true }), []);
  assert.deepEqual(other([docs[0], docs[2]]), [], 'nothing for this year: search them all');
});

test('corrective search: nothing in this year\'s texts → the other years, before any rewrite', async () => {
  const calls = [];
  const search = async (args, opts) => { calls.push(opts); return opts.allYears ? { found: true, best_score: 0.9, results: [{}] }
    : { found: false, best_score: 0.1, results: [], other_years_left_out: 2 }; };
  const out = await correctiveSearch(search)({ query: 'q' });
  assert.equal(out.corrective.answered_by, 'other_years');
  assert.equal(calls.length, 2);
});

test('not found: an out-of-date document is named only when it speaks to the question', async () => {
  const search = async () => ({ found: false, best_score: 0.01, results: [], note: 'Not found.', not_searched: { why: 'expired', documents: [{ title: 'Car policy' }, { title: 'Old lease' }] } });
  const none = await correctiveSearch(search)({ query: 'q' });
  assert.equal(none.not_searched, undefined);
  const lease = { title: 'Old lease', valid_from: null, valid_until: '2025-03-31' };
  const hit = await correctiveSearch(search, async () => [lease])({ query: 'q' });
  assert.deepEqual(hit.not_searched.documents, [lease]);
  assert.match(hit.note, /"Old lease" \(valid earlier to 2025-03-31\)/);
});

// ── through the app ──────────────────────────────────────────────────────────
let app;
before(async () => { app = await startDocsApp(); });
after(() => app.close());
const search = async (body) => (await app.api('/api/rag/search', { method: 'POST', body: { query: 'waiting period', ...body } })).body;

test('upload with dates, see the status, search without it, find it for its own year, change the dates', async () => {
  const bad = await app.upload('old.pdf', pdfBytes('x'), { valid_from: '2025-01-01', valid_until: '2024-01-01' });
  assert.equal(bad.status, 400);
  assert.equal((await app.upload('old.pdf', pdfBytes('x'), { valid_until: '2024-02-31' })).status, 400);
  const old = (await app.upload('Old policy.pdf', pdfBytes('old'), { valid_from: '2023-04-01', valid_until: '2024-03-31' })).body.document;
  await app.idle();
  assert.equal(old.validity, 'expired');

  const only = await search({});
  assert.equal(only.found, false);
  assert.deepEqual(only.not_searched.documents, [{ title: 'Old policy', valid_from: '2023-04-01', valid_until: '2024-03-31' }]);
  assert.match(only.note, /out of date/);

  const current = (await app.upload('New policy.pdf', pdfBytes('new'))).body.document;
  await app.idle();
  await search({});
  assert.deepEqual(app.worker.calls.at(-1).filters.exclude_document_ids, [old.id]);
  await search({ as_of: '2023' });
  assert.equal(app.worker.calls.at(-1).filters.exclude_document_ids, undefined, 'the current one has no dates, so it counts for 2023 too');
  assert.equal((await search({ as_of: 'last year' })).error?.includes('as_of'), true);

  const set = await app.api(`/api/documents/${current.id}`, { method: 'PATCH', body: { valid_from: todayIst(), valid_until: null } });
  assert.deepEqual([set.body.validity, set.body.valid_from], ['active', todayIst()]);
  await search({ as_of: '2023' });
  assert.deepEqual(app.worker.calls.at(-1).filters.exclude_document_ids, [current.id]);
  const again = await app.api(`/api/documents/${old.id}`, { method: 'PATCH', body: {} });
  assert.equal(again.body.validity, 'active', 'dates cleared: valid again');
  assert.equal((await app.api('/api/documents/999', { method: 'PATCH', body: {} })).status, 404);
  assert.equal((await app.api('/api/documents')).body.rows.length, 2, 'nothing is ever deleted by itself');
});

test('changing the dates changes the data version, so a cached answer is not repeated', () => {
  const db = openDb(':memory:');
  db.prepare(`INSERT INTO documents (collection, doc_type, title, mime, size_bytes, content_hash, created_at, updated_at)
    VALUES ('personal','policy','P','text/plain',1,'h','t','t')`).run();
  const v = () => db.prepare('SELECT version FROM data_version').get().version;
  const before = v();
  db.prepare(`UPDATE documents SET valid_until = '2025-01-01'`).run();
  assert.equal(v(), before + 1);
});
