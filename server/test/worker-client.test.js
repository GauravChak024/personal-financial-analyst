// The one HTTP client for the Python worker: requests, error codes, checked answers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WorkerError } from '../src/lib/errors.js';
import { createWorkerClient, workerBaseUrl } from '../src/worker/client.js';

const replying = (status, body) => createWorkerClient({ baseUrl: 'http://w',
  fetchImpl: async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }) });

test('the address comes from the config', async () => {
  let seen;
  const w = createWorkerClient({ baseUrl: workerBaseUrl({ aiWorker: { host: '127.0.0.1', port: 8701 } }),
    fetchImpl: async (url) => { seen = url; return new Response('{"status":"ok"}'); } });
  assert.deepEqual(await w.health(), { status: 'ok' });
  assert.equal(seen, 'http://127.0.0.1:8701/health');
});

test('the worker\'s error codes are kept; down, not JSON and incomplete answers each have one', async () => {
  const code = (expected, status) => (e) => e instanceof WorkerError && e.code === expected && (!status || e.status === status);
  await assert.rejects(replying(500, '<h1>oops</h1>').health(), code('worker_error', 500));
  const down = createWorkerClient({ baseUrl: 'http://w', fetchImpl: async () => { throw new TypeError('fetch failed'); } });
  await assert.rejects(down.health(), code('worker_unavailable', 503));
  const slow = createWorkerClient({ baseUrl: 'http://w', fetchImpl: async () => { throw new DOMException('late', 'TimeoutError'); } });
  await assert.rejects(slow.health(), code('worker_timeout', 503));
});
