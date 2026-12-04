// The search_docs MCP tool, called with the SDK's own client.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { pdfBytes, startDocsApp } from './docs-fixtures.js';

let app, ids;
before(async () => {
  app = await startDocsApp();
  const policy = await app.upload('Star Health Policy.pdf', pdfBytes('policy'), { doc_type: 'policy' });
  const faq = await app.upload('80D FAQ.txt', Buffer.from('faq'), { collection: 'tax-rules', doc_type: 'faq', tax_year: '2025-26' });
  await app.idle();
  ids = { policy: policy.body.document.id, faq: faq.body.document.id };
  const now = new Date().toISOString();
  app.db.prepare(`INSERT INTO conversations (id, created_at, updated_at) VALUES ('c_doc', ?, ?)`).run(now, now);
  app.db.prepare(`INSERT INTO messages (id, conversation_id, role, status, created_at) VALUES ('m_doc', 'c_doc', 'assistant', 'streaming', ?)`).run(now);
});
after(() => app.close());

async function connect(headers = { 'x-pfa-conversation': 'c_doc', 'x-pfa-message': 'm_doc' }) {
  const client = new Client({ name: 'pfa-docs-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${app.base}/mcp`), { requestInit: { headers } }));
  return client;
}
const call = async (client, args) => JSON.parse((await client.callTool({ name: 'search_docs', arguments: args })).content[0].text);

test('published with its schema and a description that keeps totals out of documents', async () => {
  const client = await connect();
  const tool = (await client.listTools()).tools.find((t) => t.name === 'search_docs');
  assert.deepEqual(tool.inputSchema.properties.collections.items.enum, ['personal', 'tax-rules', 'web-cache']);
  assert.deepEqual(tool.inputSchema.required, ['query']);
  assert.match(tool.description, /cite/);
  assert.match(tool.description, /Never take money totals/);
  await client.close();
});

test('our agent: ranked results with citations, the filters passed on, evidence stored for the message', async () => {
  const client = await connect();
  const r = await call(client, { query: 'waiting period for pre-existing diseases', collections: ['personal'], k: 3 });
  assert.equal(r.found, true);
  assert.equal(r.results.length, 1);
  const hit = r.results[0];
  assert.deepEqual([hit.document_id, hit.title, hit.page, hit.collection], [ids.policy, 'Star Health Policy', 2, 'personal']);
  assert.equal(hit.citation, '"Star Health Policy", Star Health Policy > Exclusions > 4.2 Waiting period, p. 2');
  assert.match(hit.text, /36 months/);
  assert.deepEqual(Object.keys(r.timings_ms), ['bm25', 'vector', 'rerank', 'total']);
  assert.equal(r.note, undefined);
  const req = app.worker.calls.filter((c) => c.method === 'retrieve').at(-1);
  assert.deepEqual([req.query, req.filters, req.k, req.rewrite], ['waiting period for pre-existing diseases', { collections: ['personal'] }, 3, false]);

  const ev = app.db.prepare('SELECT tool, conversation_id, message_id, client, args_json FROM evidence WHERE id = ?').get(r.evidence_id);
  assert.deepEqual([ev.tool, ev.conversation_id, ev.message_id, ev.client], ['search_docs', 'c_doc', 'm_doc', 'agent']);
  assert.deepEqual(JSON.parse(ev.args_json), { query: 'waiting period for pre-existing diseases', collections: ['personal'], k: 3 });
  const shown = (await app.api(`/api/evidence/${r.evidence_id}`)).body;
  assert.equal(shown.result.results[0].citation, hit.citation, 'the evidence panel shows the same result');

  const both = await call(client, { query: '80D limit for parents', tax_year: '2025-26', doc_types: ['faq', 'policy'] });
  assert.deepEqual(both.results.map((x) => x.document_id).sort(), [ids.policy, ids.faq].sort());
  assert.deepEqual(app.worker.calls.at(-1).filters, { tax_year: '2025-26', doc_types: ['faq', 'policy'] });
  await client.close();
});

test('weak evidence → found false, no results, a "not found" note; results for removed documents are dropped', async () => {
  const client = await connect();
  app.worker.state.retrieve = (req, index) => ({ found: false, best_score: 0.12, threshold: 0.35, timings_ms: { total: 9 },
    results: [...index.values()].map((d) => ({ document_id: d.document_id, title: d.title, collection: d.collection, doc_type: d.doc_type,
      section_path: 'Intro', page: 1, chunk_id: 1, text: 'unrelated', snippet: 'unrelated', rrf_score: 0.01, rerank_score: 0.12 })) });
  const weak = await call(client, { query: 'does my policy cover space travel' });
  assert.deepEqual([weak.found, weak.results, weak.best_score, weak.threshold], [false, [], 0.12, 0.35]);
  assert.match(weak.note, /Not found in your documents/);

  app.worker.state.retrieve = () => ({ found: true, best_score: 0.9, threshold: 0.35, results: [
    { document_id: 999, title: 'Deleted policy', collection: 'personal', doc_type: 'policy', section_path: 'X', page: 1, chunk_id: 5, text: 'old', snippet: 'old', rrf_score: 0.03, rerank_score: 0.9 },
  ], whole_document: { document_id: 999, title: 'Deleted policy', collection: 'personal', text: 'old' }, timings_ms: {} });
  const orphan = await call(client, { query: 'anything' });
  assert.deepEqual([orphan.found, orphan.results, orphan.whole_document], [false, [], undefined], 'a document Node no longer has is never cited');

  app.worker.state.retrieve = (req) => ({ found: true, best_score: 0.01, threshold: 0.35, timings_ms: {}, results: [
    { document_id: ids.faq, title: '80D FAQ', collection: 'tax-rules', doc_type: 'faq', section_path: 'Q2', page: null, chunk_id: 9, text: 'Q2', snippet: 'Q2', rrf_score: 0.03, rerank_score: 0.01 }],
    whole_document: { document_id: String(ids.faq), title: '80D FAQ', collection: 'tax-rules', doc_type: 'faq', tokens: 900, text: 'Q: 80D? A: 25,000.' } });
  const whole = await call(client, { query: 'summarise the FAQ', document_ids: [ids.faq] });
  assert.deepEqual([whole.found, whole.results, whole.whole_document.citation, whole.note], [true, [], '"80D FAQ"', undefined],
    'a whole small document counts as found (the model reads it); weak ranked results are left out');
  app.worker.state.retrieve = null;
  await client.close();
});

test('aggregates only (outside clients by default): personal documents are never searched or returned', async () => {
  const outside = await connect({});
  const r = await call(outside, { query: 'waiting period' });
  assert.ok(r.results.length >= 1 && r.results.every((x) => x.collection !== 'personal'));
  assert.deepEqual(app.worker.calls.at(-1).filters.collections, ['tax-rules', 'web-cache']);
  const n = app.worker.calls.length;
  const personal = await call(outside, { query: 'waiting period', collections: ['personal'] });
  assert.deepEqual([personal.found, personal.results], [false, []]);
  assert.match(personal.note, /not shared with this model/);
  assert.equal(app.worker.calls.length, n, 'the worker was not even asked');
  assert.equal(app.db.prepare('SELECT client FROM evidence WHERE id = ?').get(personal.evidence_id).client, 'outside');
  await outside.close();

  // Belt and braces: even if the worker returned a personal result to a public-only search, it is dropped.
  app.worker.state.retrieve = () => ({ found: true, best_score: 0.9, threshold: 0.35, timings_ms: {}, results: [
    { document_id: ids.policy, title: 'Star Health Policy', collection: 'personal', doc_type: 'policy', section_path: 'X', page: 1, chunk_id: 1, text: 'private', snippet: 'p', rrf_score: 0.03, rerank_score: 0.9 }] });
  const leak = await app.docs.toolHandlers.search_docs({ query: 'x', k: 5 }, { rowsAllowed: false });
  assert.deepEqual([leak.found, leak.results], [false, []]);
  app.worker.state.retrieve = null;
});

test('nothing indexed in the chosen collection → no worker call; worker down and bad arguments → readable errors', async () => {
  const client = await connect();
  const n = app.worker.calls.length;
  const empty = await call(client, { query: 'saved page about HRA', collections: ['web-cache'] });
  assert.deepEqual([empty.found, app.worker.calls.length], [false, n]);
  assert.match(empty.note, /no indexed documents/);

  app.worker.state.down = true;
  const down = await call(client, { query: 'waiting period' });
  assert.match(down.error, /document search is not available right now: AI worker is not reachable/);
  app.worker.state.down = false;

  const bad = await client.callTool({ name: 'search_docs', arguments: { query: 'x', collections: ['secret'], k: 50 } });
  assert.equal(bad.isError, true, 'the MCP layer checks the schema first');
  assert.match(bad.content[0].text, /collections/);
  await client.close();
});

test('POST /api/rag/search: the same search, with weak results and scores shown for the demo', async () => {
  app.worker.state.retrieve = (req, index) => ({ found: false, best_score: 0.2, threshold: 0.35, timings_ms: { bm25: 1, vector: 2, rerank: 30, total: 33 },
    results: [...index.values()].slice(0, 1).map((d) => ({ document_id: d.document_id, title: d.title, collection: d.collection, doc_type: d.doc_type,
      section_path: 'Intro', page: 1, chunk_id: 1, text: 't', snippet: 's', rrf_score: 0.016, rerank_score: 0.2 })) });
  const r = await app.api('/api/rag/search', { method: 'POST', body: { query: 'room rent limit' } });
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.found, r.body.results.length, r.body.results[0].rerank_score, r.body.threshold], [false, 1, 0.2, 0.35]);
  app.worker.state.retrieve = null;
  assert.equal((await app.api('/api/rag/search', { method: 'POST', body: { query: '' } })).status, 400);
  app.worker.state.down = true;
  const down = await app.api('/api/rag/search', { method: 'POST', body: { query: 'room rent' } });
  assert.deepEqual([down.status, down.body.code], [503, 'worker_unavailable']);
  app.worker.state.down = false;
});
