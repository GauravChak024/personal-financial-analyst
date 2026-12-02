// /api/investments and /api/capital-gains.
import { Router } from 'express';
import { found, idParam } from '../http/errors.js';
import { checkTaxYear } from '../lib/dates.js';
import { singleFile } from '../http/upload.js';
import { presentGains, presentImport } from './present.js';

export function investmentsRouter({ investments }) {
  const r = Router();
  r.post('/investments/import', singleFile(), async (req, res) => {
    const out = await investments.upload({ kind: req.body?.kind || null, fileName: req.file.originalname, bytes: req.file.buffer });
    res.status(201).json({ ...out, import: presentImport(out.import) });
  });
  r.get('/investments/imports', (_req, res) => res.json(investments.list()));
  r.get('/investments/imports/:id', (req, res) => res.json(presentImport(found(investments.get(idParam(req))))));
  r.post('/investments/imports/:id/accept', (req, res) => res.json(presentImport(found(investments.accept(idParam(req), req.body?.note)))));
  r.delete('/investments/imports/:id', (req, res) => { found(investments.remove(idParam(req))); res.status(204).end(); });
  r.get('/capital-gains', (req, res) => res.json(presentGains(investments.capitalGains(checkTaxYear(req.query.year)))));
  return r;
}
