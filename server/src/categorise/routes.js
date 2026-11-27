// /api/categories, /api/rules, /api/review and /api/categorise.
import { Router } from 'express';
import { found, idParam } from '../http/errors.js';
import { ValidationError } from '../lib/errors.js';
import { groupQueue, listQueue } from './queue.js';

export function categoriseRouter({ db, categoriser }) {
  const { categories } = categoriser;
  const r = Router();

  r.get('/categories', (_req, res) => res.json(categories.list()));
  r.post('/categories', (req, res) => res.status(201).json(categories.create(req.body ?? {})));
  r.put('/categories/:id', (req, res) => res.json(found(categories.update(idParam(req), req.body ?? {}))));
  r.post('/categories/:id/merge', (req, res) => {
    const into = Number(req.body?.into_id);
    if (!Number.isInteger(into) || into < 1) throw new ValidationError('into_id: required');
    res.json(categories.merge(idParam(req), into));
  });
  r.delete('/categories/:id', (req, res) => {
    found(categories.remove(idParam(req), req.query.move_to ? Number(req.query.move_to) : null));
    res.status(204).end();
  });

  r.get('/rules', (_req, res) => res.json(categoriser.listRules()));
  r.post('/rules', (req, res) => res.status(201).json(categoriser.createRule(req.body ?? {})));
  r.put('/rules/:id', (req, res) => res.json(found(categoriser.updateRule(idParam(req), req.body ?? {}))));
  r.delete('/rules/:id', (req, res) => { found(categoriser.deleteRule(idParam(req))); res.status(204).end(); });

  r.get('/review', (req, res) => {
    const grouped = req.query.group === '1';
    const q = listQueue(db, grouped ? { ...req.query, limit: 5000, offset: 0 } : req.query);
    res.json(grouped ? { total: q.total, groups: groupQueue(q.rows) } : q);
  });
  r.post('/review/fix', (req, res) => {
    const { ids, category_id, rule } = req.body ?? {};
    res.json(categoriser.fix({ ids, category_id, rule: rule || null }));
  });

  r.get('/categorise/owner-names', (_req, res) => res.json({ names: categoriser.ownerNames() }));
  r.put('/categorise/owner-names', (req, res) => res.json(categoriser.setOwnerNames(req.body?.names)));
  r.get('/categorise/status', (_req, res) => res.json(categoriser.status()));
  r.post('/categorise/run', async (req, res) => {
    const redo = !!req.body?.redo;
    if (req.body?.wait) return res.json(await categoriser.run({ redo }));
    return res.status(202).json(categoriser.start({ redo }));
  });
  r.post('/categorise/train', async (_req, res) => res.json(await categoriser.train()));
  r.get('/categorise/models', (_req, res) => res.json(categoriser.models()));
  return r;
}
