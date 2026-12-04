// The job runner: one job at a time, priority order, progress, retries.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../src/db/index.js';
import { createJobRunner, PermanentJobError } from '../src/docs/jobs.js';

const quiet = { error: () => {} };

test('one at a time, highest priority first, then oldest; progress and result are stored', async () => {
  const db = openDb(':memory:');
  const order = [];
  let active = 0, maxActive = 0;
  const run = async (p, { progress }) => {
    active += 1; maxActive = Math.max(maxActive, active);
    order.push(p.name);
    progress(40);
    await new Promise((r) => setTimeout(r, 5));
    active -= 1;
    return { name: p.name };
  };
  const runner = createJobRunner({ db, handlers: { ingest: { run }, reindex: { run } }, log: quiet });
  const a = runner.enqueue('ingest', { name: 'a' });          // queued before start: nothing runs yet
  runner.enqueue('ingest', { name: 'b' });
  runner.enqueue('reindex', { name: 'urgent' }, { priority: 10 });
  assert.equal(runner.repo.get(a.id).status, 'queued');
  runner.start();
  await runner.idle();
  assert.deepEqual(order, ['urgent', 'a', 'b']);
  assert.equal(maxActive, 1);
  const done = runner.repo.get(a.id);
  assert.deepEqual([done.status, done.progress, done.attempts, done.result], ['done', 100, 1, { name: 'a' }]);
  assert.ok(done.started_at && done.finished_at);
});

test('passing failures retry with backoff, at most 2 times; onFail hears final only on the last', async () => {
  const db = openDb(':memory:');
  const fails = [];
  let calls = 0;
  const runner = createJobRunner({ db, retryDelayMs: 5, log: quiet, handlers: {
    ingest: { run: async () => { calls += 1; throw new Error('worker down'); }, onFail: (_p, e, { final }) => fails.push(final) },
  } });
  runner.start();
  const job = runner.enqueue('ingest', {}, { documentId: 7 });
  await runner.idle();
  const j = runner.repo.get(job.id);
  assert.deepEqual([calls, j.status, j.attempts, j.error, j.document_id], [3, 'failed', 3, 'worker down', 7]);
  assert.deepEqual(fails, [false, false, true]);
});

test('a retry that succeeds ends done; a permanent failure is not retried', async () => {
  const db = openDb(':memory:');
  let n = 0;
  const runner = createJobRunner({ db, retryDelayMs: 5, log: quiet, handlers: {
    ingest: { run: async () => { n += 1; if (n === 1) throw new Error('timeout'); return { ok: true }; } },
    delete: { run: async () => { throw new PermanentJobError('unsupported file', 'unsupported_type'); } },
  } });
  runner.start();
  const ok = runner.enqueue('ingest');
  const bad = runner.enqueue('delete');
  await runner.idle();
  assert.deepEqual([runner.repo.get(ok.id).status, runner.repo.get(ok.id).attempts], ['done', 2]);
  assert.deepEqual([runner.repo.get(bad.id).status, runner.repo.get(bad.id).attempts], ['failed', 1]);
  assert.throws(() => runner.enqueue('mine'), /unknown job type/);
});

test('a custom retryable() decides which failures are passing', async () => {
  const db = openDb(':memory:');
  let n = 0;
  const runner = createJobRunner({ db, retryDelayMs: 5, log: quiet, retryable: (e) => e.code === 'worker_unavailable',
    handlers: { ingest: { run: async () => { n += 1; throw Object.assign(new Error('bad pdf'), { code: 'empty_document' }); } } } });
  runner.start();
  runner.enqueue('ingest');
  await runner.idle();
  assert.equal(n, 1);
});

test('survives a restart: a job left running goes back to the queue and runs once the runner starts', async () => {
  const db = openDb(':memory:');
  const first = createJobRunner({ db, handlers: {}, log: quiet });
  const job = first.enqueue('ingest', { name: 'interrupted' });
  db.prepare(`UPDATE jobs SET status = 'running', attempts = 1 WHERE id = ?`).run(job.id);   // the server died mid-job

  const seen = [];
  const second = createJobRunner({ db, log: quiet, handlers: { ingest: { run: async (p) => { seen.push(p.name); } } } });
  assert.equal(second.start(), 1);
  await second.idle();
  assert.deepEqual(seen, ['interrupted']);
  assert.deepEqual([second.repo.get(job.id).status, second.repo.get(job.id).attempts], ['done', 2]);
});

test('stop(): the queue waits; jobs without a handler fail', async () => {
  const db = openDb(':memory:');
  const runner = createJobRunner({ db, handlers: {}, log: quiet });
  runner.start();
  runner.stop();
  const job = runner.enqueue('recheck_url');
  await runner.idle();
  assert.equal(runner.repo.get(job.id).status, 'queued');
  runner.start();
  await runner.idle();
  assert.match(runner.repo.get(job.id).error, /no handler/);
});
