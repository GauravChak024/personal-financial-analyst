// /api/tax: rules packs, the what-if calculator, the tax check, the profile and deductions.
import { Router } from 'express';
import { checkTaxYear, taxYearOf, todayIst } from '../lib/dates.js';
import { calc } from './engine/calc.js';

/** onApproved: called after a pack is approved, to classify the stored sales again. */
export function taxRouter({ rules, tax, now = () => Date.now(), onApproved = () => {} }) {
  const r = Router();

  r.get('/tax/rules', (_req, res) => res.json({ packs: rules.list() }));
  r.post('/tax/rules/:year/approve', (req, res) => {
    const status = rules.approve(checkTaxYear(req.params.year));
    onApproved();
    res.json(status);
  });

  r.post('/tax/calc', (req, res) => {
    const { tax_year: year, ...input } = req.body ?? {};
    const { pack, version } = rules.get(checkTaxYear(year ?? taxYearOf(todayIst(now()))));
    res.json({ ...calc(pack, input), estimate: true, pack_version: version });
  });

  r.get('/tax/check', (req, res) => res.json(tax.check(checkTaxYear(req.query.year))));
  r.get('/tax/deductions', (req, res) => res.json(tax.deductions(checkTaxYear(req.query.year))));
  r.get('/tax/profile/:year', (req, res) => res.json(tax.profile.get(checkTaxYear(req.params.year))));
  r.put('/tax/profile/:year', (req, res) => res.json(tax.profile.put(checkTaxYear(req.params.year), req.body ?? {})));

  return r;
}
