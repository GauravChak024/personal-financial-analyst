// Checks the calculator's input and turns it into paise. Two names for the same money are folded into one.
import * as z from 'zod';
import { AppError } from '../../lib/errors.js';
import { AGE_BANDS, CG_HEADS } from '../pack-schema.js';
import { toPaise } from './money.js';

export class CalcInputError extends AppError {
  constructor(message) { super(message, { code: 'bad_input' }); }
}

const amt = z.number().finite().min(0).max(1e12);
const part = (shape) => z.strictObject(shape).partial().optional();

/** The input fields, also published as the tax_calc tool's arguments. */
export const INPUT_SHAPE = {
  regime: z.enum(['new', 'old', 'both']).optional(),
  age_band: z.enum(AGE_BANDS).optional(),
  salary: part({ gross: amt, exempt_allowances: amt, professional_tax: amt, employer_nps: amt }),
  house_property: part({ self_occupied_interest: amt, let_out_income: z.number().finite().min(-1e12).max(1e12) }),
  other_income: part({ savings_interest: amt, deposit_interest: amt, dividends: amt, other: amt }),
  capital_gains: part({
    stcg_111a: amt, ltcg_112a: amt, stcg_slab: amt, ltcg_other: amt,
    by_rate: z.array(z.strictObject({ head: z.enum(CG_HEADS), rate_pct: z.number().min(0).max(100).nullable(), amount: amt })),
  }),
  deductions: z.record(z.string().min(1).max(20), z.union([amt,
    z.strictObject({ self: amt, parents: amt, parents_senior: z.boolean() }).partial()])).optional(),
  tds: amt.optional(),
  advance_tax: amt.optional(),
};
const inputSchema = z.strictObject(INPUT_SHAPE);

const p = (v) => toPaise(v ?? 0);
/** The pack's names for home-loan interest: self-occupied (a deduction with a limit) and let-out (loss set-off rules). */
export const SELF_OCCUPIED = '24(b)_self_occupied';
export const LET_OUT = '24(b)_let_out';

/** → normalised input in paise. Throws CalcInputError listing every problem. */
export function normaliseInput(raw) {
  const parsed = inputSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    throw new CalcInputError(parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; '));
  }
  const v = parsed.data;
  const ded = { ...(v.deductions ?? {}) };
  const num = (k) => p(typeof ded[k] === 'number' ? ded[k] : 0);
  const interest = Math.max(p(v.house_property?.self_occupied_interest), num('24(b)'), num(SELF_OCCUPIED));
  delete ded['24(b)'];
  delete ded[SELF_OCCUPIED];
  const employerNps = Math.max(p(v.salary?.employer_nps), p(typeof ded['80CCD(2)'] === 'number' ? ded['80CCD(2)'] : 0));
  if (employerNps) ded['80CCD(2)'] = employerNps / 100;

  const deductions = {};
  for (const [k, val] of Object.entries(ded)) {
    deductions[k] = typeof val === 'number' ? p(val)
      : { self: p(val.self), parents: p(val.parents), parents_senior: !!val.parents_senior };
  }

  const cg = v.capital_gains ?? {};
  const gains = cg.by_rate
    ? cg.by_rate.map((g) => ({ head: g.head, rate_pct: g.rate_pct, amount: p(g.amount) }))
    : CG_HEADS.map((head) => ({ head, rate_pct: undefined, amount: p(cg[head]) }));
  if (cg.by_rate && CG_HEADS.some((h) => cg[h])) {
    throw new CalcInputError('capital_gains: give either by_rate or the head totals, not both');
  }

  return {
    regime: v.regime ?? null,
    age_band: v.age_band ?? 'below_60',
    salary: { gross: p(v.salary?.gross), exempt: p(v.salary?.exempt_allowances), professional_tax: p(v.salary?.professional_tax) },
    house: { interest, let_out: p(v.house_property?.let_out_income) },
    other: { savings_interest: p(v.other_income?.savings_interest), deposit_interest: p(v.other_income?.deposit_interest),
      dividends: p(v.other_income?.dividends), other: p(v.other_income?.other) },
    gains: gains.filter((g) => g.amount > 0),
    deductions,
    tds: p(v.tds),
    advance_tax: p(v.advance_tax),
  };
}
