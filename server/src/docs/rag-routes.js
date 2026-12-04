// /api/rag: index status, re-index, and the test search, which also shows results too weak for the chat.
import { Router } from 'express';
import { ToolError, ValidationError } from '../lib/errors.js';
import { presentJob } from './present.js';
import { PRIORITY } from './service.js';
import { DOCS_TOOL_SPECS } from './tool-spec.js';
import { flagOf } from './validate.js';
import * as z from 'zod';

const searchArgs = z.object(DOCS_TOOL_SPECS.search_docs.shape);

/** documents: documents service; worker: docs worker client; scheduler: docs scheduler; search: doc search. */
export function ragRouter({ documents, worker, scheduler, search }) {
  const r = Router();

  r.get('/rag/status', async (_req, res) => {
    let index = null, workerError = null;
    try { index = await worker.ragStatus(); } catch (e) { workerError = e.message; }
    const model = typeof index?.embed_model === 'string' ? index.embed_model : null;
    res.json({
      worker: index, worker_error: workerError, embed_model: model,
      documents: documents.docs.counts(),
      stale_documents: model ? documents.docs.staleEmbeddings(model).length : null,
      reindex_job: presentJob(documents.runner.repo.open('reindex')[0] ?? null),
    });
  });

  r.post('/rag/reindex', async (req, res) => {
    if (!flagOf(req.body?.all)) {
      const out = await scheduler.checkEmbeddings();
      if (out.error) return res.status(503).json({ error: out.error, code: 'worker_unavailable' });
      return res.status(out.job ? 202 : 200).json({ embed_model: out.embed_model, stale_documents: out.stale, job: presentJob(out.job) });
    }
    const open = documents.runner.repo.open('reindex')[0];
    if (open) return res.status(202).json({ job: presentJob(open) });
    const ids = documents.docs.list({ status: 'ready' }).map((d) => d.id).reverse();
    if (!ids.length) return res.json({ job: null });
    const job = documents.runner.enqueue('reindex', { document_ids: ids, embed_model: null }, { priority: PRIORITY.reindex });
    res.status(202).json({ job: presentJob(job) });
  });

  r.post('/rag/search', async (req, res) => {
    const parsed = searchArgs.safeParse(req.body ?? {});
    if (!parsed.success) throw new ValidationError(parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
    try {
      res.json(await search.search(parsed.data, { showWeak: true, rewrite: flagOf(req.body?.rewrite) }));
    } catch (e) {
      if (e instanceof ToolError) return res.status(503).json({ error: e.message, code: 'worker_unavailable' });
      throw e;
    }
  });

  return r;
}
