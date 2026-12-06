// /api/feedback: rate an answer, and turn a disliked one into an eval case.
import { Router } from 'express';
import { found, queryText } from '../http/errors.js';

export function feedbackRouter({ repo }) {
  const r = Router();
  const answer = (x) => found(x, 'no finished answer with that id');
  r.get('/feedback', (req, res) => res.json(repo.list({ caseStatus: queryText(req.query.status), conversationId: queryText(req.query.conversation_id) })));
  r.put('/feedback/:messageId', (req, res) => res.json(answer(repo.rate(req.params.messageId, req.body ?? {}))));
  r.post('/feedback/:messageId/case', (req, res) => res.status(201).json(answer(repo.accept(req.params.messageId, req.body ?? {}))));
  r.post('/feedback/:messageId/reject', (req, res) => res.json(answer(repo.reject(req.params.messageId))));
  return r;
}
