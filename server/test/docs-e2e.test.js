// Documents through the real Python worker. Runs only when asked for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createWorkerClient } from '../src/worker/client.js';
import { startDocsApp } from './docs-fixtures.js';

const POLICY = `# Sample Health Shield Policy

## 1. Definitions
Hospitalisation means admission to a hospital for at least 24 consecutive hours.

## 4. Exclusions
### 4.1 Initial waiting period
Claims arising in the first 30 days of cover are not paid, except for accidents.
### 4.2 Pre-existing diseases
Pre-existing diseases are covered only after a waiting period of 36 months of continuous cover.
### 4.3 Room rent
Room rent is capped at 1% of the sum insured per day.
`;
const FAQ = `Q1. What is the deduction limit under section 80D for a policy for my parents who are senior citizens?
A1. Up to 50,000 rupees a year for the premium paid for parents who are senior citizens.

Q2. Can I claim 80D for a premium paid in cash?
A2. No. Premiums paid in cash do not qualify; preventive health check-ups up to 5,000 rupees may be paid in cash.
`;

test('real worker: upload → ready → search_docs cites the right section; not found; delete', { timeout: 300_000 }, async (t) => {
  if (process.env.PFA_DOCS_E2E !== '1') return t.skip('set PFA_DOCS_E2E=1 (and PFA_WORKER_URL) to run against the real worker');
  const worker = createWorkerClient({ baseUrl: process.env.PFA_WORKER_URL ?? 'http://127.0.0.1:8721' });
  const app = await startDocsApp({ worker, rag: { jobs: { retryDelayMs: 1000 } } });
  const timings = {};
  const client = new Client({ name: 'pfa-docs-e2e', version: '1.0.0' });
  try {
    let started = Date.now();
    const policy = await app.upload('Health Shield Policy.md', Buffer.from(POLICY), { doc_type: 'policy' });
    const faq = await app.upload('80D FAQ.txt', Buffer.from(FAQ), { collection: 'tax-rules', doc_type: 'faq', tax_year: '2025-26' });
    assert.deepEqual([policy.status, faq.status], [202, 202], JSON.stringify([policy.body, faq.body]));
    await app.idle();
    timings.ingest_both = Date.now() - started;
    for (const id of [policy.body.document.id, faq.body.document.id]) {
      const d = (await app.api(`/api/documents/${id}`)).body;
      assert.equal(d.status, 'ready', `${d.title}: ${d.error}`);
      assert.ok(d.chunks >= 1 && d.embed_model, JSON.stringify(d));
    }

    await client.connect(new StreamableHTTPClientTransport(new URL(`${app.base}/mcp`), { requestInit: { headers: { 'x-pfa-conversation': 'c_e2e' } } }));
    const search = async (args) => {
      const s = Date.now();
      const r = JSON.parse((await client.callTool({ name: 'search_docs', arguments: args })).content[0].text);
      return { r, ms: Date.now() - s };
    };
    const waiting = await search({ query: 'waiting period for pre-existing diseases', collections: ['personal'] });
    timings.search_policy = waiting.ms;
    assert.equal(waiting.r.found, true, JSON.stringify(waiting.r));
    assert.ok(waiting.r.results.length >= 1, 'a strong ranked hit, not only the whole document');
    assert.match(waiting.r.results[0].section_path, /4\.2 Pre-existing diseases/);
    assert.match(waiting.r.results[0].citation, /^"Health Shield Policy", .*4\.2/);
    assert.match(waiting.r.results[0].text, /36 months/);
    assert.ok(waiting.r.evidence_id);

    const parents = await search({ query: '80D limit for senior citizen parents', tax_year: '2025-26', collections: ['tax-rules'] });
    timings.search_faq = parents.ms;
    assert.equal(parents.r.found, true, JSON.stringify(parents.r));
    assert.match(JSON.stringify(parents.r.results[0] ?? parents.r.whole_document), /50,000/);

    // No filter: with a filter that selects one small document the worker returns it whole (found: true) and
    // the model decides; here the reranker threshold must say "not found" on its own.
    const none = await search({ query: 'is cosmetic dental surgery abroad covered under my car insurance', k: 3 });
    timings.search_not_found = none.ms;
    t.diagnostic(`not-found probe: found=${none.r.found} best=${none.r.best_score} threshold=${none.r.threshold}`);
    assert.equal(none.r.found, false, JSON.stringify(none.r));
    assert.deepEqual(none.r.results, []);

    started = Date.now();
    for (const id of [policy.body.document.id, faq.body.document.id]) assert.equal((await app.api(`/api/documents/${id}`, { method: 'DELETE' })).status, 202);
    await app.idle();
    timings.delete_both = Date.now() - started;
    const ids = [policy.body.document.id, faq.body.document.id];
    const left = await worker.retrieve({ query: 'waiting period 80D', filters: { document_ids: ids }, k: 5, rewrite: false });
    assert.deepEqual([left.results.length, left.whole_document ?? null], [0, null], 'their chunks are gone from the worker index');
    t.diagnostic(`timings ms: ${JSON.stringify(timings)}`);
  } finally {
    await client.close().catch(() => {});
    app.close();
  }
});
