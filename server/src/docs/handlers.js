// The indexing jobs: ingest, delete, re-index. They keep each document's status in step with the work.
import { WorkerError } from '../lib/errors.js';
import { isPassing } from '../worker/client.js';
import { PermanentJobError } from './jobs.js';

const isCount = (v) => v === null || v === undefined || (Number.isInteger(v) && v >= 0);

/** The worker's /ingest answer, checked before it is stored. */
function checkIngest(out) {
  if (!out || !Number.isInteger(out.chunks) || out.chunks < 0 || !isCount(out.parents) || !isCount(out.tokens) ||
    !isCount(out.pages) || (out.embed_model !== undefined && typeof out.embed_model !== 'string')) {
    throw new PermanentJobError('the AI worker sent an /ingest answer this server cannot read', 'bad_worker_output');
  }
  return out;
}

const ingestRequest = (d) => ({ document_id: d.id, path: d.file_path, collection: d.collection, doc_type: d.doc_type,
  tax_year: d.tax_year ?? null, title: d.title, source_url: d.source_url ?? null });

/** docs: documents repo; worker: docs worker client; storage: doc storage. recheck_url is added by urls.js. */
export function createJobHandlers({ docs, worker, storage }) {
  /** Index one document now. → the stored counts, or null when the document is gone. */
  async function ingestOne(id, progress = () => {}) {
    const d = docs.get(id);
    if (!d) return null;
    docs.update(id, { status: 'ingesting', error: null, error_code: null });
    progress(10);
    const out = checkIngest(await worker.ingest(ingestRequest(d)));
    if (!docs.get(id)) return null;   // removed meanwhile: its delete job, queued behind this one, cleans the index
    const counts = { chunks: out.chunks, parents: out.parents ?? null, tokens: out.tokens ?? null, pages: out.pages ?? null };
    docs.update(id, { status: 'ready', ...counts, embed_model: out.embed_model ?? null,
      warnings_json: JSON.stringify(Array.isArray(out.warnings) ? out.warnings.slice(0, 20) : []) });
    return { ...counts, embed_model: out.embed_model ?? null, ms: out.ms ?? null };
  }

  const markFailed = (id, err, final) => {
    if (!docs.get(id)) return;
    docs.update(id, final ? { status: 'failed', error: err.message, error_code: err.code ?? null }
      : { status: 'queued', error: `${err.message} (will retry)`, error_code: err.code ?? null });
  };

  return {
    ingestOne,

    ingest: {
      run: async ({ document_id }, { progress }) => (await ingestOne(document_id, progress)) ?? { skipped: 'document removed' },
      onFail: ({ document_id }, err, { final }) => markFailed(document_id, err, final),
    },

    // Chunks and vectors first, then the file. The row is already gone (removed when the user asked).
    delete: {
      run: async ({ document_id, file_path }) => {
        let removed = 0;
        try {
          removed = (await worker.deleteDocument(document_id)).removed_chunks ?? 0;
        } catch (e) {
          if (!(e instanceof WorkerError && e.status === 404)) throw e;   // never indexed: nothing to remove
        }
        storage.remove(file_path);
        return { removed_chunks: removed };
      },
      onFail: ({ file_path }, _err, { final }) => { if (final) storage.remove(file_path); },
    },

    // Re-embed every listed document (embedding model changed). A document the worker refuses is marked
    // failed and the rest go on; a worker outage fails the job, and the retry skips documents already done.
    reindex: {
      run: async ({ document_ids = [], embed_model = null }, { progress }) => {
        const out = { reindexed: 0, failed: 0, skipped: 0 };
        for (const [i, id] of document_ids.entries()) {
          const d = docs.get(id);
          if (!d || (embed_model && d.status === 'ready' && d.embed_model === embed_model)) out.skipped += 1;
          else {
            try {
              (await ingestOne(id)) ? (out.reindexed += 1) : (out.skipped += 1);
            } catch (e) {
              if (isPassing(e)) {   // still indexed with the old model: stays ready, and stale for the next check
                docs.update(id, { status: 'ready' });
                throw e;
              }
              markFailed(id, e, true);
              out.failed += 1;
            }
          }
          progress(((i + 1) / document_ids.length) * 100);
        }
        return out;
      },
    },
  };
}
