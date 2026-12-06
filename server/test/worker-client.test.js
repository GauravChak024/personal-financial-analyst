// The one HTTP client for the Python worker: requests, error codes, checked answers, the chat event stream, aborting.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { WorkerError } from '../src/lib/errors.js';
import { createWorkerClient, workerBaseUrl } from '../src/worker/client.js';

const replying = (status, body) => createWorkerClient({ baseUrl: 'http://w',
  fetchImpl: async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }) });

test('a call posts JSON to its route and returns the answer; the address comes from the config', async () => {
  let seen;
  const w = createWorkerClient({ baseUrl: workerBaseUrl({ aiWorker: { host: '127.0.0.1', port: 8701 } }),
    fetchImpl: async (url, init) => { seen = { url, body: JSON.parse(init.body) }; return new Response('{"kind":"csv","sheets":[]}'); } });
  assert.deepEqual(await w.extract({ path: 'C:/x.csv' }), { kind: 'csv', sheets: [] });
  assert.deepEqual(seen, { url: 'http://127.0.0.1:8701/extract', body: { path: 'C:/x.csv' } });
});

test('the worker\'s error codes are kept; down, not JSON and incomplete answers each have one', async () => {
  const code = (expected, status) => (e) => e instanceof WorkerError && e.code === expected && (!status || e.status === status);
  await assert.rejects(replying(422, { error: 'upload an open copy', code: 'password_protected' }).extract({ path: 'p' }), code('password_protected', 422));
  await assert.rejects(replying(500, '<h1>oops</h1>').extract({ path: 'p' }), code('worker_error', 500));
  await assert.rejects(replying(200, {}).extractFacts({ message: 'm' }), code('worker_error'));
  const down = createWorkerClient({ baseUrl: 'http://w', fetchImpl: async () => { throw new TypeError('fetch failed'); } });
  await assert.rejects(down.health(), code('worker_unavailable', 503));
  const slow = createWorkerClient({ baseUrl: 'http://w', fetchImpl: async () => { throw new DOMException('late', 'TimeoutError'); } });
  await assert.rejects(slow.health(), code('worker_timeout', 503));
});

// ── the chat stream, over a real connection ──────────────────────────────────
let server, worker, closedEarly = false;
before(async () => {
  server = createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const { message } = JSON.parse(raw);
    if (message === 'refused') { res.writeHead(422); return res.end('{"error":"bad llm block","code":"bad_request"}'); }
    res.writeHead(200, { 'content-type': 'application/x-ndjson' });
    if (message === 'slow') {
      res.write('{"type":"status","text":"Routing"}\n');
      res.on('close', () => { closedEarly = !res.writableFinished; });
      return undefined;   // never ends: the client has to abort
    }
    res.write('{"type":"tok');   // one event in two pieces, two events in one, a bad line, no final newline
    await new Promise((r) => setTimeout(r, 10));
    res.write('en","text":"Hi"}\n{"type":"token","text":" there"}\nnot json\n');
    return res.end('{"type":"final","answer":"Hi there"}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  worker = createWorkerClient({ baseUrl: `http://127.0.0.1:${server.address().port}` });
});
after(() => { server.closeAllConnections(); server.close(); });
const collect = async (stream) => { const out = []; for await (const e of stream) out.push(e); return out; };

test('chat events arrive whole, however they were split; an unreadable line becomes an error event', async () => {
  const events = await collect(worker.chat({ message: 'hi' }));
  assert.deepEqual(events.map((e) => e.type), ['token', 'token', 'error', 'final']);
  assert.equal(events[2].code, 'bad_event');
  await assert.rejects(collect(worker.chat({ message: 'refused' })), (e) => e.code === 'bad_request' && e.message === 'bad llm block');
});

test('aborting a chat closes the connection, which stops the agent', async () => {
  const ac = new AbortController();
  const seen = [];
  await assert.rejects((async () => {
    for await (const e of worker.chat({ message: 'slow' }, { signal: ac.signal })) { seen.push(e.type); ac.abort(); }
  })());
  assert.deepEqual(seen, ['status']);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(closedEarly, true);
});
