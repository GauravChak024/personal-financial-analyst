// /api/accounts and /api/imports.
import { Router } from 'express';
import { found, idParam } from '../http/errors.js';
import { singleFile } from '../http/upload.js';
import { createAccountsRepo } from './accounts.js';
import { createImportPipeline } from './pipeline.js';

export function importRouter({ db, providers, worker, uploadsDir, onCommitted = null }) {
  const accounts = createAccountsRepo(db);
  const pipeline = createImportPipeline({ db, providers, worker, uploadsDir, onCommitted });
  const r = Router();

  r.get('/accounts', (_req, res) => res.json(accounts.list()));
  r.post('/accounts', (req, res) => res.status(201).json(accounts.create(req.body ?? {})));
  r.put('/accounts/:id', (req, res) => res.json(found(accounts.update(idParam(req), req.body ?? {}))));
  r.delete('/accounts/:id', (req, res) => { found(accounts.remove(idParam(req))); res.status(204).end(); });

  r.get('/imports', (_req, res) => res.json(pipeline.list()));
  r.post('/imports', singleFile(), async (req, res) => {
    const { originalname: fileName, buffer: bytes } = req.file;
    res.status(201).json(await pipeline.upload({ accountId: Number(req.body?.account_id), fileName, bytes }));
  });
  r.get('/imports/:id', (req, res) => res.json(found(pipeline.detail(idParam(req)))));
  r.post('/imports/:id/commit', (req, res) => res.json(found(pipeline.commit(idParam(req), req.body ?? {}))));
  r.post('/imports/:id/undo', (req, res) => res.json(found(pipeline.undo(idParam(req), req.body ?? {}))));
  r.post('/imports/:id/reinfer', async (req, res) => res.status(201).json(found(await pipeline.reinfer(idParam(req)))));
  r.post('/imports/:id/discard', (req, res) => res.json(found(pipeline.discard(idParam(req)))));
  return r;
}
