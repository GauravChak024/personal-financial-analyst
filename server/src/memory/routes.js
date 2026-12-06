// /api/memory: the facts the chat may use. Proposals wait here until the user saves or dismisses them.
import { Router } from 'express';
import { found, idParam, queryText } from '../http/errors.js';
import { KEYS } from './facts.js';

export function memoryRouter({ repo, extractor }) {
  const r = Router();
  r.get('/memory', (req, res) => res.json(repo.list({ status: queryText(req.query.status), conversationId: queryText(req.query.conversation_id) })));
  r.get('/memory/status', (_req, res) => res.json({ keys: KEYS, proposer: extractor.status() }));
  r.post('/memory', (req, res) => res.status(201).json(repo.add(req.body ?? {})));
  r.patch('/memory/:id', (req, res) => res.json(found(repo.edit(idParam(req), req.body ?? {}))));
  r.delete('/memory/:id', (req, res) => { found(repo.remove(idParam(req))); res.status(204).end(); });
  r.post('/memory/:id/confirm', (req, res) => res.json(found(repo.confirm(idParam(req)))));
  r.post('/memory/:id/dismiss', (req, res) => res.json(found(repo.dismiss(idParam(req)))));
  return r;
}
