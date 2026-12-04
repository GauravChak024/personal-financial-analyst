// Test helpers: a fake Python worker for the document tests.
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkerError } from '../src/lib/errors.js';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db/index.js';
import { memorySecrets } from '../src/secrets.js';

export const EMBED_MODEL = 'Qwen3-Embedding-0.6B-Q8_0';

/** A minimal valid-looking PDF header plus a key the fake worker reads. */
export const pdfBytes = (key) => Buffer.from(`%PDF-1.7\n${key}\n`);

/**
 * behaviour: file key → WorkerError to throw, a function (call) → answer, or nothing (a normal answer).
 * The fake keeps an index: document_id → { chunks, title, collection, … } so delete and retrieve are realistic.
 */
export function fakeDocsWorker(behaviour = {}) {
  const calls = [];
  const index = new Map();
  const state = { embedModel: EMBED_MODEL, down: false, retrieve: null };
  const keyOf = (path) => readFileSync(path, 'utf8').split('\n').find((l) => l && !l.startsWith('%PDF')) ?? '';
  const guard = () => { if (state.down) throw new WorkerError('AI worker is not reachable (is it running on :8701?)', 'worker_unavailable', 503); };

  return {
    calls, index, state,
    async ingest(req) {
      calls.push({ method: 'ingest', ...req });
      guard();
      const b = behaviour[keyOf(req.path)];
      if (b instanceof Error) throw b;
      if (typeof b === 'function') { const out = await b(req); if (out instanceof Error) throw out; if (out) return out; }
      const chunks = 4;
      index.set(req.document_id, { ...req, chunks });
      return { document_id: req.document_id, chunks, parents: 2, tokens: 1500, pages: req.path.endsWith('.pdf') ? 3 : null,
        embed_model: state.embedModel, content_hash: 'worker-hash', ms: 12, warnings: [] };
    },
    async deleteDocument(id) {
      calls.push({ method: 'delete', document_id: id });
      guard();
      const had = index.get(id);
      index.delete(id);
      return { removed_chunks: had?.chunks ?? 0 };
    },
    async retrieve(req) {
      calls.push({ method: 'retrieve', ...req });
      guard();
      if (state.retrieve) return state.retrieve(req, index);   // a test's own answer
      const docs = [...index.values()].filter((d) => !req.filters?.collections || req.filters.collections.includes(d.collection));
      const results = docs.slice(0, req.k ?? 5).map((d, i) => ({
        document_id: d.document_id, title: d.title, collection: d.collection, doc_type: d.doc_type, tax_year: d.tax_year,
        section_path: `${d.title} > Exclusions > 4.2 Waiting period`, page: 2, chunk_id: 100 + i,
        text: 'Pre-existing diseases are covered after a waiting period of 36 months.', snippet: 'waiting period of 36 months',
        rrf_score: 0.032 - i * 0.001, rerank_score: 0.91 - i * 0.1,
      }));
      return { found: results.length > 0, best_score: results[0]?.rerank_score ?? 0, threshold: 0.35, results,
        timings_ms: { bm25: 2, vector: 5, rerank: 40, total: 50 } };
    },
    async ragStatus() {
      calls.push({ method: 'status' });
      guard();
      return { embed_model: state.embedModel, documents: index.size, chunks: [...index.values()].reduce((s, d) => s + d.chunks, 0), index_bytes: 4096 };
    },
  };
}

/** Start the app on a free port with temp uploads, the fake worker and (optionally) a fake URL fetcher. */
export async function startDocsApp({ worker = fakeDocsWorker(), fetcher = null, rag = {}, db = openDb(':memory:') } = {}) {
  const cfg = structuredClone(loadConfig());
  cfg.import = { uploadsDir: mkdtempSync(join(tmpdir(), 'pfa-docs-')) };
  cfg.rag = { ...(cfg.rag ?? {}), ...rag, jobs: { retryDelayMs: 5, ...(rag.jobs ?? {}) } };
  const app = createApp({ db, secrets: memorySecrets(), cfg, worker, urlFetcher: fetcher });
  const server = await new Promise((res) => { const s = app.listen(0, '127.0.0.1', () => res(s)); });
  cfg.app.port = server.address().port;   // the local-only guard checks the Host header against it
  const base = `http://127.0.0.1:${cfg.app.port}`;
  const docs = app.locals.docs;
  const api = async (path, { method = 'GET', body } = {}) => {
    const r = await fetch(base + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: r.status === 204 ? null : await r.json() };
  };
  const upload = async (name, bytes, fields = {}) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries({ collection: 'personal', doc_type: 'policy', ...fields })) if (v !== undefined) fd.append(k, v);
    fd.append('file', new Blob([bytes]), name);
    const r = await fetch(`${base}/api/documents`, { method: 'POST', body: fd });
    return { status: r.status, body: await r.json() };
  };
  return { db, cfg, base, api, upload, worker, docs, idle: () => docs.documents.idle(),
    close: () => { docs.stop(); server.close(); } };
}

/**
 * A fake internet for the URL fetcher: dns maps host → addresses (default one public address), pages maps a URL →
 * { status, headers, body (string | Buffer | array of chunks) } or a function (url, addresses, opts) → that.
 * hops records every request with the addresses it was pinned to. Used with the real createUrlFetcher, so the
 * SSRF guard, redirects, type and size checks are the real ones.
 */
export function fakeWeb({ pages = {}, dns = {} } = {}) {
  const hops = [];
  const lookup = async (host) => {
    const a = dns[host] ?? ['93.184.216.34'];
    if (a instanceof Error) throw a;
    return a.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
  };
  const hop = async (url, addresses, opts) => {
    hops.push({ url: url.href, addresses: addresses.map((a) => a.address) });
    let page = pages[url.href];
    if (typeof page === 'function') page = await page(url, addresses, opts);
    if (!page) page = { status: 404, headers: {}, body: 'not found' };
    const chunks = Array.isArray(page.body) ? page.body : [page.body ?? ''];
    const state = { destroyed: false };
    hops.at(-1).state = state;
    return { status: page.status ?? 200, headers: page.headers ?? {}, destroy: () => { state.destroyed = true; },
      body: (async function* () { for (const c of chunks) { if (state.destroyed) return; yield Buffer.from(c); } })() };
  };
  return { hops, lookup, hop, pages, dns };
}

export const html = (title, text = 'Section 80C allows a deduction of up to 1.5 lakh.') => ({ status: 200,
  headers: { 'content-type': 'text/html; charset=utf-8' }, body: `<html><head><title>${title}</title></head><body><h1>${title}</h1><p>${text}</p></body></html>` });
