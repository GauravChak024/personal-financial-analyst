// Everything Node asks the Python worker to do, in one list. Tests pass a fake with only the methods they need.
import { WorkerError } from '../lib/errors.js';
import { readNdjson } from './ndjson.js';

const MINUTE = 60_000;
/** A call that waits for a model: the model's own timeout for each call it makes, plus some slack. */
const modelTime = (llm, calls = 1) => (llm?.timeout_ms ?? 2 * MINUTE) * calls + 30_000;

export const workerBaseUrl = (cfg) => `http://${cfg.aiWorker?.host ?? '127.0.0.1'}:${cfg.aiWorker?.port ?? 8701}`;

export function createWorkerClient({ baseUrl, fetchImpl = fetch }) {
  async function send(method, path, body, signal) {
    let res;
    try {
      res = await fetchImpl(baseUrl + path, { method, signal, headers: body ? { 'content-type': 'application/json' } : {},
        body: body ? JSON.stringify(body) : undefined });
    } catch (e) {
      if (e?.name === 'TimeoutError') throw new WorkerError(`AI worker timed out on ${path}`, 'worker_timeout', 503);
      if (signal?.aborted) throw signal.reason ?? e;
      throw new WorkerError('AI worker is not reachable (is it running?)', 'worker_unavailable', 503);
    }
    if (res.ok) return res;
    const data = await res.json().catch(() => null);
    throw new WorkerError(typeof data?.error === 'string' ? data.error : `AI worker error (HTTP ${res.status})`,
      typeof data?.code === 'string' ? data.code : 'worker_error', res.status);
  }

  /** One JSON call. needs: a field the answer must have, so a wrong answer fails here and not later. */
  async function call(method, path, body, { timeoutMs, needs = null, signal = null }) {
    const timeout = AbortSignal.timeout(timeoutMs);
    const res = await send(method, path, body, signal ? AbortSignal.any([signal, timeout]) : timeout);
    const data = await res.json().catch(() => null);
    if (!data || typeof data !== 'object' || (needs && data[needs] === undefined)) {
      throw new WorkerError(`AI worker sent an answer to ${path} that Node can't read`, 'worker_error');
    }
    return data;
  }
  const post = (path, body, options) => call('POST', path, body, options);

  return {
    health: () => call('GET', '/health', null, { timeoutMs: 5_000 }),

    // statements
    extract: ({ path }) => post('/extract', { path }, { timeoutMs: 2 * MINUTE }),
    inferLayout: (req) => post('/infer-layout', req, { timeoutMs: modelTime(req.llm) }),
    categorize: (req) => post('/categorize', req, { timeoutMs: req.use_llm ? modelTime(req.llm, 4) : 30_000 }),
    train: (req) => post('/train', req, { timeoutMs: 10 * MINUTE }),

    // investments and tax
    extractCas: ({ path }) => post('/extract-cas', { path }, { timeoutMs: 2 * MINUTE }),
    extractTaxPnl: (req) => post('/extract-tax-pnl', req, { timeoutMs: modelTime(req.llm, 2) }),
    extractForm16: (req) => post('/extract-form16', req, { timeoutMs: modelTime(req.llm, 2) }),

    // knowledge base
    ingest: (doc) => post('/ingest', doc, { timeoutMs: 10 * MINUTE }),
    deleteDocument: (id) => call('DELETE', `/documents/${encodeURIComponent(id)}`, null, { timeoutMs: 30_000 }),
    retrieve: (req) => post('/retrieve', req, { timeoutMs: MINUTE }),
    ragStatus: () => call('GET', '/rag/status', null, { timeoutMs: 5_000 }),

    // chat and reports
    extractFacts: (req) => post('/memory/extract', req, { timeoutMs: modelTime(req.llm), needs: 'proposals' }),
    compact: (req) => post('/compact', req, { timeoutMs: modelTime(req.llm), needs: 'compacted' }),
    writeSection: (req, { signal } = {}) => post('/report/section', req, { timeoutMs: modelTime(req.llm, 2), needs: 'markdown', signal }),
    /** One chat turn: yields the agent's events as they arrive. Aborting the signal stops the agent. */
    async* chat(req, { signal } = {}) {
      yield* readNdjson((await send('POST', '/chat', req, signal)).body);
    },
  };
}

/** Worth another try later: the worker or its embedding server is down or slow. */
const PASSING = new Set(['worker_unavailable', 'worker_timeout', 'embed_unavailable']);
export const isPassing = (e) => e instanceof WorkerError && (PASSING.has(e.code) || (e.code === 'worker_error' && e.status >= 500));
