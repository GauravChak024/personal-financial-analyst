// /api/documents. Adding answers 202 at once: indexing runs in the background and the page polls its progress.
import { Router } from 'express';
import { found, idParam, queryText } from '../http/errors.js';
import { singleFile } from '../http/upload.js';
import { presentDocument, presentJob } from './present.js';

/** extra: the routers for URLs and search, mounted here too. */
export function documentsRouter({ documents, maxUploadMb = 25, extra = [], today }) {
  const r = Router();
  const view = (d) => presentDocument(d, documents.openJobs().get(d.id), today());
  const queued = ({ document, job }) => ({ document: presentDocument(document, job, today()), job: presentJob(job) });

  r.post('/documents', singleFile({ maxMb: maxUploadMb }), (req, res) => {
    const { collection, doc_type, tax_year, title, valid_from, valid_until } = req.body ?? {};
    res.status(202).json(queued(documents.upload({ fileName: req.file.originalname, bytes: req.file.buffer, collection, doc_type, tax_year, title, valid_from, valid_until })));
  });
  r.get('/documents', (req, res) => {
    const open = documents.openJobs();
    const [collection, status, doc_type, tax_year] = ['collection', 'status', 'doc_type', 'tax_year'].map((k) => queryText(req.query[k]));
    res.json({ rows: documents.list({ collection, status, doc_type, tax_year }).map((d) => presentDocument(d, open.get(d.id), today())) });
  });
  r.get('/documents/:id', (req, res) => {
    const d = found(documents.get(idParam(req)));
    res.json({ ...view(d), jobs: documents.jobs({ documentId: d.id, limit: 20 }).map(presentJob) });
  });
  r.patch('/documents/:id', (req, res) => res.json(view(found(documents.setValidity(idParam(req), req.body ?? {})))));
  r.delete('/documents/:id', (req, res) => res.status(202).json({ job: presentJob(found(documents.remove(idParam(req)))) }));
  r.post('/documents/:id/reingest', (req, res) => res.status(202).json(queued(found(documents.reingest(idParam(req))))));

  for (const router of extra) r.use(router);
  return r;
}
