// Migration 009 (documents, jobs) and the documents repo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { createDocumentsRepo } from '../src/docs/documents-repo.js';

const doc = (over = {}) => ({ collection: 'personal', doc_type: 'policy', title: 'Health policy', mime: 'application/pdf',
  size_bytes: 10, content_hash: 'h1', ...over });

test('documents: unique (content_hash, collection); the same file may sit in two collections', () => {
  const repo = createDocumentsRepo(openDb(':memory:'));
  const id = repo.create(doc());
  assert.throws(() => repo.create(doc({ title: 'again' })), /UNIQUE/);
  assert.ok(repo.create(doc({ collection: 'tax-rules', doc_type: 'faq' })) > id);
  const d = repo.get(id);
  assert.deepEqual([d.status, d.watched, d.warnings, d.chunks], ['queued', false, [], null]);
  assert.equal(repo.byHash('h1', 'personal').id, id);
});

test('documents: CHECK constraints refuse unknown collections, types, statuses and malformed tax years', () => {
  const db = openDb(':memory:');
  const repo = createDocumentsRepo(db);
  assert.throws(() => repo.create(doc({ collection: 'secret' })), /CHECK/);
  assert.throws(() => repo.create(doc({ doc_type: 'novel' })), /CHECK/);
  assert.throws(() => repo.create(doc({ tax_year: '2025' })), /CHECK/);
  const id = repo.create(doc({ tax_year: '2025-26' }));
  assert.throws(() => repo.update(id, { status: 'lost' }), /CHECK/);
  assert.throws(() => db.prepare(`INSERT INTO jobs (type, created_at) VALUES ('mine', 'x')`).run(), /CHECK/);
  assert.throws(() => db.prepare(`INSERT INTO jobs (type, progress, created_at) VALUES ('ingest', 101, 'x')`).run(), /CHECK/);
});

test('documents: ids are never reused (the worker index is keyed by them)', () => {
  const repo = createDocumentsRepo(openDb(':memory:'));
  const a = repo.create(doc({ content_hash: 'a' }));
  const b = repo.create(doc({ content_hash: 'b' }));
  assert.ok(repo.remove(b));
  assert.equal(repo.create(doc({ content_hash: 'c' })), b + 1);
  assert.ok(a < b);
});

test('documents repo: update keeps to known columns; stale embeddings, due rechecks and ready ids', () => {
  const repo = createDocumentsRepo(openDb(':memory:'));
  const a = repo.create(doc({ content_hash: 'a' }));
  const b = repo.create(doc({ content_hash: 'b', collection: 'web-cache', doc_type: 'web_page', source_url: 'https://x.in/', watched: true }));
  repo.update(a, { status: 'ready', embed_model: 'old', warnings_json: JSON.stringify(['w']), id: 99, collection: 'x' });
  repo.update(b, { status: 'ready', embed_model: 'new' });
  assert.deepEqual([repo.get(a).collection, repo.get(a).warnings], ['personal', ['w']]);
  assert.deepEqual(repo.staleEmbeddings('new'), [a]);
  assert.deepEqual(repo.dueForRecheck('2099-01-01'), [b]);
  repo.update(b, { last_checked_at: '2026-12-12T00:00:00Z' });
  assert.deepEqual(repo.dueForRecheck('2026-12-11T00:00:00Z'), []);
  assert.deepEqual([...repo.readyIds([a, b, 77])].sort(), [a, b]);
  assert.deepEqual(repo.list({ collection: 'web-cache' }).map((d) => d.id), [b]);
  assert.deepEqual(repo.counts(), { ready: 2 });
});
