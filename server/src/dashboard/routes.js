// /api/dashboard and /api/transactions. Read-only.
import { Router } from 'express';
import { listTransactions } from '../transactions/list.js';
import { dashboardSummary } from './summary.js';

export function moneyRouter({ db }) {
  const r = Router();
  r.get('/dashboard', (req, res) => res.json(dashboardSummary(db, { period: typeof req.query.period === 'string' && req.query.period ? req.query.period : null })));
  r.get('/transactions', (req, res) => res.json(listTransactions(db, req.query)));
  return r;
}
