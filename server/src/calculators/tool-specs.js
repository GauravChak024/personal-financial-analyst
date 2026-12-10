// What the model sees of each calculator. Arguments are flat and in rupees because a small model fills those best.
import * as z from 'zod';

const rupees = z.number().finite().positive().max(1e11);
const pct = z.number().finite().min(0).max(60);
const years = z.number().finite().positive().max(60);
const months = z.number().int().positive().max(720);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'a date as YYYY-MM-DD');
const flows = z.array(z.strictObject({ date, amount: rupees })).min(1).max(120);

const term = { years: years.optional().describe('the period in years (may be a fraction); may be combined with months'),
  months: months.optional().describe('the period in months, or the extra months on top of years') };
const growthRate = pct.optional().describe('expected return in % a year; leave it out when the question gives none ' +
  '(the result then shows a few rates side by side)');
const stepUp = z.number().finite().min(0).max(100).optional().describe('raise the monthly amount by this % every year (step-up SIP)');

export const CALC_TOOL_SPECS = {
  sip_calc: {
    description: 'What investing grows to: a monthly SIP, a lump sum, or both, with an optional yearly step-up. Returns ' +
      'the amount invested, the final value, the gain and a row per year. Amounts in RUPEES (10 lakh = 1000000). With ' +
      'inflation_pct it adds the value in today\'s money. Never compute growth yourself: quote these figures.',
    shape: {
      monthly: rupees.optional().describe('the monthly SIP, in rupees'),
      lump_sum: rupees.optional().describe('an amount invested once at the start, in rupees'),
      annual_return_pct: growthRate, ...term, step_up_pct: stepUp,
      inflation_pct: pct.optional().describe('also give the final value in today\'s money at this inflation'),
    },
  },
  goal_calc: {
    description: 'Planning for a target amount. Give years → the monthly SIP needed. Give monthly (what can be saved) ' +
      'instead → how long it takes. Give neither → how long it takes at the user\'s OWN average monthly savings, read ' +
      'from their transactions ("at my current savings, when will I have 10 lakh?"). Amounts in RUPEES.',
    shape: {
      target: rupees.describe('the amount wanted, in rupees (1 crore = 10000000)'),
      ...term,
      monthly: rupees.optional().describe('what is saved each month, in rupees; leave it out to use the user\'s own average'),
      already_saved: rupees.optional().describe('money already put aside for this goal, in rupees'),
      annual_return_pct: growthRate, step_up_pct: stepUp,
      inflation_pct: pct.optional().describe('when the target is in today\'s prices: raise it by this inflation'),
    },
  },
  returns_calc: {
    description: 'The yearly rate of return of an investment. One amount in, one out: CAGR (invested_amount, ' +
      'current_value and years, or from and to). A regular SIP: XIRR (monthly_investment, months, current_value). Dated ' +
      'cash flows: XIRR (invested and received lists, plus current_value if still held). Amounts in RUPEES, all positive.',
    shape: {
      invested_amount: rupees.optional().describe('one amount put in, in rupees'),
      current_value: rupees.optional().describe('what it is worth now, or what it was sold for, in rupees'),
      years: years.optional().describe('how long it was held, in years'),
      from: date.optional().describe('the day it was bought (YYYY-MM-DD), instead of years'),
      to: date.optional().describe('the day of current_value (YYYY-MM-DD); default today'),
      monthly_investment: rupees.optional().describe('a regular monthly SIP, in rupees'),
      months: months.optional().describe('how many monthly instalments were paid'),
      invested: flows.optional().describe('dated amounts put in'),
      received: flows.optional().describe('dated amounts received (withdrawals, dividends, sale)'),
    },
  },
  deposit_calc: {
    description: 'Fixed deposit (principal) or recurring deposit (monthly): the maturity amount, the interest earned and ' +
      'the effective yearly rate. Compounding is quarterly unless the question says otherwise. Amounts in RUPEES. Also ' +
      'for plain compound or simple interest on an amount.',
    shape: {
      principal: rupees.optional().describe('fixed deposit: the amount deposited once, in rupees'),
      monthly: rupees.optional().describe('recurring deposit: the monthly instalment, in rupees'),
      annual_rate_pct: pct.optional().describe('interest rate in % a year; leave it out when the question gives none'),
      ...term,
      compounding: z.enum(['monthly', 'quarterly', 'half_yearly', 'yearly', 'simple']).default('quarterly')
        .describe('how often interest is added; "simple" = no compounding'),
    },
  },
  inflation_calc: {
    description: 'What rising prices do to money: what something costing amount today will cost later (future_cost), what ' +
      'that same amount will be worth later in today\'s money (purchasing power, how money loses value), and the real ' +
      'return after inflation when nominal_return_pct is given. Amounts in RUPEES. Inflation defaults to 6% a year.',
    shape: {
      amount: rupees.optional().describe('the amount in rupees (leave it out for a real return only)'),
      ...term,
      inflation_pct: pct.optional().describe('inflation in % a year; default 6'),
      nominal_return_pct: pct.optional().describe('a return in % a year, to see what is left after inflation'),
    },
  },
  loan_calc: {
    description: 'Loans with monthly payments. Give any two of principal, tenure (years/months) and emi, and it finds the ' +
      'third: the EMI, how long it takes, or the loan an EMI can afford; plus total interest and a row per year. ' +
      'Changes: part_payment (a lump-sum prepayment) and/or new_annual_rate_pct, after after_months EMIs, returns both ' +
      'choices: keep the EMI and finish sooner, or keep the tenure and pay a lower EMI, with the interest saved. "Prepay or invest?": add invest_instead_pct and it compares the two. ' +
      'extra_monthly / extra_yearly: regular extra payments. Amounts in RUPEES. Never compute an EMI yourself.',
    shape: {
      principal: rupees.optional().describe('the loan amount, or the balance left today, in rupees (50 lakh = 5000000)'),
      annual_rate_pct: pct.optional().describe('interest rate in % a year; leave it out when the question gives none'),
      ...term,
      emi: rupees.optional().describe('the monthly payment, in rupees'),
      part_payment: rupees.optional().describe('a one-time prepayment, in rupees'),
      invest_instead_pct: pct.optional().describe('with part_payment: compare prepaying with investing that money at this % a year ("prepay or invest?")'),
      new_annual_rate_pct: pct.optional().describe('the rate after a rate change or a move to another lender'),
      after_months: z.number().int().min(0).max(720).default(0).describe('EMIs already paid when the change happens (0 = now)'),
      extra_monthly: rupees.optional().describe('extra paid with every EMI, in rupees'),
      extra_yearly: rupees.optional().describe('extra paid once every 12 months, in rupees'),
    },
  },
};
