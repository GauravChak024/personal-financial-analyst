// Documents from web pages. A watched page is fetched daily and indexed again only if it changed.
import { Router } from 'express';
import { ConflictError, ValidationError } from '../lib/errors.js';
import { sha256 } from '../lib/hash.js';
import { presentDocument, presentJob } from './present.js';
import { PRIORITY } from './service.js';
import { checkUrl, FetchError } from './url-guard.js';
import { collectionOf, docTypeOf, flagOf, optionalTaxYear, titleOf, validityDatesOf } from './validate.js';

const URL_COLLECTIONS = ['web-cache', 'tax-rules'];

/** The title for a page with no <title>: host and path. */
const fallbackTitle = (href) => { const u = new URL(href); return `${u.hostname}${u.pathname === '/' ? '' : u.pathname}`; };

/** documents: documents service; fetcher: url-fetch.js. → { add(input) → { document, job } } */
export function createUrlService({ documents, fetcher, now = () => Date.now() }) {
  async function add({ url, collection, doc_type, tax_year, watch, title, valid_from, valid_until }) {
    const coll = collectionOf(collection ?? 'web-cache', URL_COLLECTIONS);
    const type = docTypeOf(doc_type ?? 'web_page');
    const year = optionalTaxYear(tax_year);
    const dates = validityDatesOf({ valid_from, valid_until });
    if (typeof url !== 'string' || !url.trim()) throw new ValidationError('url: required');
    const requested = checkUrl(url).href;   // re-checks fetch what the user asked for, redirects and all
    const existing = documents.docs.byUrl(requested, coll);
    if (existing) throw new ConflictError(`this URL is already in ${coll} (as "${existing.title}")`, { code: 'already_added', document_id: existing.id });
    const fetched = await fetcher.fetch(requested);
    const out = documents.add({ bytes: fetched.bytes, mime: fetched.mime, ext: fetched.ext, collection: coll, doc_type: type,
      tax_year: year, title: titleOf(title, fetched.title ?? fallbackTitle(fetched.url)), source_url: requested, watched: flagOf(watch), ...dates });
    documents.docs.update(out.document.id, { last_checked_at: new Date(now()).toISOString() });
    return { ...out, document: documents.get(out.document.id) };
  }

  return { add };
}

/** The recheck_url job handler, given the documents service's { docs, storage, enqueue }. */
export const recheckHandler = ({ fetcher, now = () => Date.now() }) => ({ docs, storage, enqueue }) => ({
  async run({ document_id }) {
    const d = docs.get(document_id);
    if (!d?.source_url) return { skipped: 'document removed' };
    const checkedAt = new Date(now()).toISOString();
    let page;
    try {
      page = await fetcher.fetch(d.source_url);
    } catch (e) {
      if (!(e instanceof FetchError)) throw e;
      docs.update(d.id, { last_checked_at: checkedAt, error: `last re-check failed: ${e.message}`, error_code: e.code });
      return { changed: false, error: e.message };   // the copy already indexed stays; tomorrow's check tries again
    }
    const hash = sha256(page.bytes);
    if (hash === d.content_hash) {
      docs.update(d.id, { last_checked_at: checkedAt, ...(d.status === 'ready' ? { error: null, error_code: null } : {}) });
      return { changed: false };
    }
    const twin = docs.byHash(hash, d.collection);
    if (twin) {
      docs.update(d.id, { last_checked_at: checkedAt, error: `the page now matches document ${twin.id} ("${twin.title}")` });
      return { changed: false, same_as: twin.id };
    }
    const path = storage.save(d.id, hash, page.ext, page.bytes);
    docs.update(d.id, { file_path: path, content_hash: hash, mime: page.mime, size_bytes: page.bytes.length,
      last_checked_at: checkedAt, status: 'queued', error: null, error_code: null });
    if (d.file_path !== path) storage.remove(d.file_path);
    const job = enqueue('ingest', { document_id: d.id }, { priority: PRIORITY.ingest, documentId: d.id });
    return { changed: true, ingest_job: job.id };
  },
});

/** POST /api/urls */
export function urlsRouter({ urls }) {
  const r = Router();
  r.post('/urls', async (req, res) => {
    const { document, job } = await urls.add(req.body ?? {});
    res.status(202).json({ document: presentDocument(document, job), job: presentJob(job) });
  });
  return r;
}
