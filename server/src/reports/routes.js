// /api/reports: start, watch, cancel, read and delete year reviews.
import { Router } from 'express';
import { found, idParam } from '../http/errors.js';

export function reportsRouter({ repo, service }) {
  const r = Router();
  r.post('/reports', (req, res) => res.status(201).json(service.start(req.body?.tax_year)));
  r.get('/reports', (_req, res) => res.json({ reports: repo.list(), ...service.status() }));
  r.get('/reports/:id', (req, res) => res.json(found(repo.get(idParam(req)))));
  r.post('/reports/:id/cancel', (req, res) => res.json(found(service.cancel(idParam(req)))));
  r.delete('/reports/:id', (req, res) => { found(service.remove(idParam(req))); res.status(204).end(); });
  return r;
}
