// An embedding-model change re-indexes.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { WorkerError } from '../src/lib/errors.js';
import { EMBED_MODEL, fakeDocsWorker, startDocsApp } from './docs-fixtures.js';

let app, worker;
const NEW_MODEL = 'Qwen3-Embedding-4B-Q8_0';
before(async () => {
  worker = fakeDocsWorker({
    picky: () => (worker.state.embedModel === NEW_MODEL ? new WorkerError('no text left after cleaning', 'empty_document', 422) : null),
  });
  app = await startDocsApp({ worker });
  for (const key of ['one', 'two', 'picky']) await app.upload(`${key}.txt`, Buffer.from(key), { doc_type: 'other' });
  await app.idle();
});
after(() => app.close());

const models = () => app.db.prepare('SELECT title, status, embed_model FROM documents ORDER BY id').all().map((d) => [d.title, d.status, d.embed_model]);
const ingestCount = () => worker.calls.filter((c) => c.method === 'ingest').length;

test('status: the worker numbers, counts by status, nothing stale while the model is unchanged', async () => {
  const s = (await app.api('/api/rag/status')).body;
  assert.deepEqual([s.embed_model, s.stale_documents, s.documents, s.worker.documents, s.worker.chunks, s.reindex_job],
    [EMBED_MODEL, 0, { ready: 3 }, 3, 12, null]);
  assert.equal((await app.docs.scheduler.checkEmbeddings()).job, null);
  const r = await app.api('/api/rag/reindex', { method: 'POST', body: {} });
  assert.deepEqual([r.status, r.body.stale_documents, r.body.job], [200, 0, null]);
});

test('a new embedding model → one reindex job; refused documents fail, the rest move to the new model', async () => {
  worker.state.embedModel = NEW_MODEL;
  assert.equal((await app.api('/api/rag/status')).body.stale_documents, 3);
  app.docs.documents.stop();   // hold the queue so the job can be seen waiting
  const first = await app.docs.scheduler.checkEmbeddings();
  const again = await app.docs.scheduler.checkEmbeddings();
  assert.deepEqual([first.stale, first.job.type, again.job.id], [3, 'reindex', first.job.id], 'one job, not two');
  assert.equal((await app.api('/api/rag/status')).body.reindex_job.id, first.job.id);
  app.docs.documents.start();
  await app.idle();
  assert.deepEqual(models(), [['one', 'ready', NEW_MODEL], ['two', 'ready', NEW_MODEL], ['picky', 'failed', EMBED_MODEL]]);
  const job = app.docs.documents.runner.repo.get(first.job.id);
  assert.deepEqual([job.status, job.progress, job.result], ['done', 100, { reindexed: 2, failed: 1, skipped: 0 }]);
  assert.equal((await app.api('/api/documents?status=failed')).body.rows[0].error_code, 'empty_document');
  assert.equal((await app.api('/api/rag/status')).body.stale_documents, 0);
});

test('an outage mid-reindex: documents stay searchable, the retry skips the ones already done', async () => {
  const third = 'Qwen3-Embedding-8B';
  worker.state.embedModel = third;
  let n = 0, seenBetween = null;
  const realIngest = worker.ingest;
  worker.ingest = async (req) => {   // the worker is down for the second document's first try
    n += 1;
    if (n === 2) {
      setImmediate(() => { seenBetween = models().slice(0, 2); });   // after the failure is handled, before the retry
      throw new WorkerError('AI worker is not reachable (is it running on :8701?)', 'worker_unavailable', 503);
    }
    return realIngest(req);
  };
  const { job } = await app.docs.scheduler.checkEmbeddings();
  await app.idle();
  worker.ingest = realIngest;
  assert.deepEqual(seenBetween, [['one', 'ready', third], ['two', 'ready', NEW_MODEL]], 'two stayed searchable (and stale) after the failure');
  const j = app.docs.documents.runner.repo.get(job.id);
  assert.deepEqual([j.status, j.attempts, j.result], ['done', 2, { reindexed: 1, failed: 0, skipped: 1 }], 'the retry skipped "one"');
  assert.deepEqual(models().slice(0, 2), [['one', 'ready', third], ['two', 'ready', third]]);
  assert.equal(n, 3);
});

test('reindex all on request; the worker down → status says so and the stale check answers 503', async () => {
  const before = ingestCount();
  const all = await app.api('/api/rag/reindex', { method: 'POST', body: { all: true } });
  assert.deepEqual([all.status, all.body.job.type, all.body.job.payload.document_ids.length], [202, 'reindex', 2]);
  await app.idle();
  assert.equal(ingestCount() - before, 2, 'every ready document, even with the current model');

  worker.state.down = true;
  const s = (await app.api('/api/rag/status')).body;
  assert.deepEqual([s.worker, s.embed_model, s.stale_documents], [null, null, null]);
  assert.match(s.worker_error, /not reachable/);
  const r = await app.api('/api/rag/reindex', { method: 'POST', body: {} });
  assert.deepEqual([r.status, r.body.code], [503, 'worker_unavailable']);
  worker.state.down = false;
});
