// What the worker must return for each document. Checked before anything is stored.
import * as z from 'zod';
import { ASSET_CLASSES } from '../tax/pack-schema.js';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const paise = z.number().int();
const check = z.looseObject({ name: z.string(), ok: z.boolean() });

const casTxn = z.looseObject({
  date, type: z.enum(['purchase', 'redemption', 'switch_in', 'switch_out', 'dividend_reinvest', 'stamp_duty', 'stt', 'other']),
  units: z.number().nullable().optional(), nav: z.number().nullable().optional(), amount_paise: paise.nullable().optional(),
});
export const casShape = z.looseObject({
  statement_period: z.looseObject({ from: date.nullable().optional(), to: date.nullable().optional() }).optional(),
  folios: z.array(z.looseObject({
    folio: z.string().min(1), amc: z.string().nullable().optional(),
    schemes: z.array(z.looseObject({
      name: z.string().min(1), isin: z.string().nullable().optional(), amfi_code: z.string().nullable().optional(),
      asset_class: z.enum(ASSET_CLASSES), asset_class_source: z.string().nullable().optional(),
      transactions: z.array(casTxn), close_units: z.number().nullable().optional(),
      valuation_paise: paise.nullable().optional(), nav_2018_01_31: z.number().nullable().optional(),
    })),
  })),
  equities: z.array(z.looseObject({ isin: z.string().nullable().optional(), name: z.string(), units: z.number(),
    value_paise: paise.nullable().optional() })).optional(),
  checks: z.array(check).optional(),
});

const lotShape = z.looseObject({
  asset_class: z.enum(ASSET_CLASSES), isin: z.string().nullable().optional(), name: z.string().nullable().optional(),
  buy_date: date, sell_date: date, units: z.number().positive(),
  cost_paise: paise, proceeds_paise: paise, fmv_2018_paise: paise.nullable().optional(), expenses_paise: paise.nullable().optional(),
});
export const pnlShape = z.looseObject({
  lots: z.array(lotShape),
  totals: z.looseObject({ stcg_paise: paise.nullable().optional(), ltcg_paise: paise.nullable().optional() }).optional(),
  checks: z.array(check).optional(),
});

export const form16Shape = z.looseObject({
  tax_year: z.string().regex(/^\d{4}-\d{2}$/),
  part_a: z.looseObject({ tds_total_paise: paise.nullable().optional() }).optional(),
  part_b: z.looseObject({ gross_salary_paise: paise.nullable().optional() }).optional(),
  checks: z.array(check),
  regime: z.enum(['new', 'old', 'unknown']).optional(),
});

/** Parse or explain: → data, or throws an Error whose message lists the first problems. */
export function checkShape(schema, data, what) {
  const r = schema.safeParse(data);
  if (r.success) return r.data;
  const issues = r.error.issues.slice(0, 5).map((i) => `${i.path.join('.') || what}: ${i.message}`).join('; ');
  const e = new Error(`the worker's ${what} reading doesn't match the contract: ${issues}`);
  e.code = 'bad_worker_output';
  throw e;
}
