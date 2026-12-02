// What the model sees of the tax tools.
import * as z from 'zod';
import { INPUT_SHAPE } from './engine/input.js';
import { WHAT_IF_FIELDS } from './what-if.js';

const year = z.string().regex(/^\d{4}-\d{2}$/, 'a tax year like 2025-26');

export const TAX_TOOL_SPECS = {
  tax_calc: {
    description: 'Income tax for a made-up situation the question describes in full ("tax on a 20 lakh salary", "old vs new ' +
      'regime on 15 lakh with 1.5 lakh 80C"), computed by the tested tax engine from the official rules pack. It knows ' +
      'nothing about the user: for a change to their own tax use tax_check with what_if. Amounts in RUPEES. Give only ' +
      'what the question states, never a salary it doesn\'t mention; regime "both" (default) compares old and new. Returns totals per regime with ' +
      'rupee strings and the steps (each with its rule). Never compute tax yourself: quote these figures. ' +
      'Take-home pay: give payroll (or nothing: defaults are stated) and the result adds monthly in-hand pay after tax, ' +
      'employee PF and professional tax. Reverse ("what salary gives 2 lakh a month in hand?"): give ' +
      'target_take_home_monthly instead of salary.gross and it finds the gross salary. Quote the assumptions it returns.',
    shape: {
      tax_year: year.optional().describe('tax year like 2025-26 (April to March); default: the current one'),
      ...INPUT_SHAPE,
      regime: z.enum(['new', 'old', 'both']).default('both').describe('"both" compares the two regimes'),
      target_take_home_monthly: z.number().finite().positive().max(1e9).optional()
        .describe('the monthly in-hand pay wanted, in rupees (2 lakh = 200000); the tool finds the gross salary'),
      payroll: z.strictObject({
        employee_pf_monthly: z.number().finite().min(0).max(1e8).optional().describe('employee PF per month (default 1800)'),
        professional_tax_monthly: z.number().finite().min(0).max(1e5).optional().describe('professional tax per month (default 200)'),
      }).optional().describe('salary deductions for take-home pay; leave out to use the stated defaults'),
    },
  },
  tax_check: {
    description: 'The user\'s own tax position for a tax year from their documents (Form 16, CAS, broker P&L), ' +
      'interest and dividends in their transactions and their manual inputs: tax under both regimes, the regime ' +
      'used, tax already paid (TDS, advance tax) and the shortfall to pay or refund due, with the source of every ' +
      'input. Use it for "how much tax do I owe", "will I get a refund", "which regime is better for me". With what_if ' +
      'it answers "what if I had put 50,000 more into 80C": their real figures with only that changed, tax before and ' +
      'after in both regimes.',
    shape: {
      year: year.describe('tax year like 2025-26'),
      what_if: z.array(z.strictObject({
        field: z.enum(WHAT_IF_FIELDS).describe('the input that changes'),
        add: z.number().finite().min(-1e12).max(1e12).optional().describe('how much more, in rupees (negative = less)'),
        set: z.number().finite().min(0).max(1e12).optional().describe('or the new total, in rupees'),
      })).max(5).optional().describe('only for "what if" questions: the changes to the user\'s own figures; leave it out for their real tax'),
    },
  },
  capital_gains: {
    description: 'Capital gains for a tax year from the user\'s mutual-fund (CAS, matched FIFO) and share (broker P&L) ' +
      'sales: short/long term, section (111A, 112A, 112, slab), losses set off, taxable amount per head and the 112A ' +
      'exemption. group_by "head" (default), "asset" (asset class) or "scheme" (fund or share name). Amounts are ' +
      'paise with rupee strings.',
    shape: {
      year: year.describe('tax year like 2025-26'),
      group_by: z.enum(['head', 'asset', 'scheme']).default('head').describe('what each row totals'),
    },
  },
  get_rules: {
    description: 'The tax rules of a year from the approved rules pack, with their official sources: slabs and ' +
      'standard deduction, rebate (87A), surcharge, capital-gains rates and holding periods, deduction limits, ' +
      'section names under the Income-tax Act, 2025. Use it to explain a rule or a number, not to compute tax.',
    shape: {
      year: year.describe('tax year like 2025-26'),
      topic: z.enum(['slabs', 'rebate', 'surcharge', 'capital_gains', 'deductions', 'sections']).describe('which rules'),
    },
  },
};
