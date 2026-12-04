// Add, remove and re-index documents. Indexing runs as a background job.
import { basename, extname } from 'node:path';
import { ConflictError, ValidationError } from '../lib/errors.js';
import { sha256 } from '../lib/hash.js';
import { isPassing } from '../worker/client.js';
import { createDocumentsRepo } from './documents-repo.js';
import { createJobHandlers } from './handlers.js';
import { createJobRunner } from './jobs.js';
import { createDocStorage, typeOfUpload } from './storage.js';
import { collectionOf, docTypeOf, optionalTaxYear, titleOf, validityDatesOf } from './validate.js';

export const PRIORITY = { delete: 20, ingest: 10, recheck_url: 5, reindex: 0 };

export function createDocumentsService({ db, worker, storageDir, jobs = {}, recheckHandler = null, log = console }) {
  const docs = createDocumentsRepo(db);
  const storage = createDocStorage(storageDir);
  const handlers = createJobHandlers({ docs, worker, storage });
  const runner = createJobRunner({ db, handlers, retryable: isPassing, maxRetries: jobs.maxRetries ?? 2,
    retryDelayMs: jobs.retryDelayMs ?? 30_000, log });
  if (recheckHandler) handlers.recheck_url = recheckHandler({ docs, storage, enqueue: runner.enqueue });

  /** Store new bytes as a queued document and queue its ingest. → { document, job } */
  function add({ bytes, mime, ext, collection, doc_type, tax_year, title, file_name = null, source_url = null, watched = false,
    valid_from = null, valid_until = null }) {
    const hash = sha256(bytes);
    const existing = docs.byHash(hash, collection);
    if (existing) throw new ConflictError(`this document is already in ${collection} (as "${existing.title}")`, { code: 'already_added', document_id: existing.id });
    const id = docs.create({ collection, doc_type, tax_year, title, file_name, source_url, mime, size_bytes: bytes.length,
      content_hash: hash, watched, valid_from, valid_until });
    try {
      docs.update(id, { file_path: storage.save(id, hash, ext, bytes) });
    } catch (e) {
      docs.remove(id);
      throw e;
    }
    const job = runner.enqueue('ingest', { document_id: id }, { priority: PRIORITY.ingest, documentId: id });
    return { document: docs.get(id), job };
  }

  function upload({ fileName, bytes, collection, doc_type, tax_year, title, valid_from, valid_until }) {
    if (!bytes?.length) throw new ValidationError('file: empty');
    const type = typeOfUpload(fileName, bytes);
    if (!type) throw new ValidationError('file: a PDF, HTML, TXT or Markdown file');
    const name = basename(String(fileName)).slice(0, 200);
    return add({ bytes, ...type, collection: collectionOf(collection), doc_type: docTypeOf(doc_type), tax_year: optionalTaxYear(tax_year),
      title: titleOf(title, name.slice(0, name.length - extname(name).length)), file_name: name,
      ...validityDatesOf({ valid_from, valid_until }) });
  }

  /** Set or clear the dates a document is valid between; the index needs no change. → the document, or null. */
  function setValidity(id, body) {
    if (!docs.get(id)) return null;
    docs.update(id, validityDatesOf(body));
    return docs.get(id);
  }

  /** → the delete job, or null when there is no such document */
  function remove(id) {
    const d = docs.get(id);
    if (!d) return null;
    docs.remove(id);
    return runner.enqueue('delete', { document_id: id, file_path: d.file_path }, { priority: PRIORITY.delete, documentId: id });
  }

  /** Index the document again (after a failure, or on request). An ingest already waiting is reused. */
  function reingest(id) {
    const d = docs.get(id);
    if (!d) return null;
    const open = runner.repo.openForDoc(id).find((j) => j.type === 'ingest');
    if (open) return { document: d, job: open };
    docs.update(id, { status: 'queued', error: null, error_code: null });
    const job = runner.enqueue('ingest', { document_id: id }, { priority: PRIORITY.ingest, documentId: id });
    return { document: docs.get(id), job };
  }

  return {
    add, upload, setValidity, remove, reingest,
    get: (id) => docs.get(id),
    list: (filters) => docs.list(filters),
    openJobs: () => runner.repo.openByDocument(),
    jobs: (filters) => runner.repo.list(filters),
    docs, storage, runner, handlers,
    start: () => runner.start(),
    stop: () => runner.stop(),
    idle: () => runner.idle(),
  };
}
