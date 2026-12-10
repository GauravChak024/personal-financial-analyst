// loan_calc: finds whichever of amount, tenure and EMI is missing, then what prepaying or a new rate changes.
import { changeLoan, emiFor, payDown, prepayOrInvest, principalFor } from './loans.js';
import { atRates, duration, inr, need, pct, termOf, yearly } from './present.js';

const EXAMPLE_RATES = [8, 9, 10];

/** Prepay or invest, decided by figures at one date; the model only reports it. */
function comparison(a, emi, months, change) {
  if (!change.keepEmi) return {};
  const monthsLeft = months - a.after_months, monthsSaved = months - change.keepEmi.months;
  const c = prepayOrInvest({ emi, lump: a.part_payment, monthsLeft, monthsSaved, returnPct: a.invest_instead_pct });
  const investing = c.invest >= c.prepay;
  return { prepay_or_invest: {
    compared_at: `the loan's original end, ${duration(monthsLeft)} from then, at ${pct(a.invest_instead_pct)} a year`,
    if_invested: `${inr(a.part_payment)} grows to ${inr(c.invest)}`,
    if_prepaid: `the loan ends ${duration(monthsSaved)} sooner, and its freed EMIs, invested the same way, grow to ${inr(c.prepay)}`,
    larger: investing ? 'investing' : 'prepaying', larger_by: inr(Math.abs(c.invest - c.prepay)),
    keep_in_mind: 'Prepaying saves interest for certain; the investment return is only assumed, and tax on its gains is not included.' } };
}

function loanAt(a, ratePct, withRows) {
  let { principal, emi } = a;
  let months = termOf(a);
  const solved = principal === undefined ? 'principal' : months === undefined ? 'tenure' : 'emi';
  if (solved === 'principal') principal = principalFor(emi, ratePct, months);
  if (solved === 'emi') emi = emiFor(principal, ratePct, months);
  const base = payDown({ principal, ratePct, emi });
  need(base, `an EMI of ${inr(emi)} does not cover the interest on ${inr(principal)} at ${pct(ratePct)}: the loan would never end`);
  months = months ?? base.months;
  const out = { solved_for: solved === 'principal' ? 'the loan this EMI can carry' : solved,
    loan_amount: inr(principal), emi: inr(emi), tenure: duration(months), tenure_months: months,
    total_interest: inr(base.interest), total_paid: inr(base.paid) };

  if (a.part_payment || a.new_annual_rate_pct !== undefined) {
    need(a.after_months < months, `after_months must be less than the tenure (${months} months)`);
    const c = changeLoan({ principal, ratePct, emi, months, afterMonths: a.after_months, lump: a.part_payment, newRatePct: a.new_annual_rate_pct });
    const saved = (x) => (x <= base.interest ? { interest_saved: inr(base.interest - x) } : { extra_interest: inr(x - base.interest) });
    out.after_the_change = {
      when: a.after_months ? `after ${a.after_months} EMIs` : 'now', balance_before: inr(c.balanceBefore),
      ...(a.part_payment ? { part_payment: inr(Math.min(a.part_payment, c.balanceBefore)) } : {}),
      ...(c.balance === 0 ? { note: 'This part-payment clears the whole loan: check that the loan and the payment were not mixed up.' } : {}),
      ...(a.new_annual_rate_pct !== undefined ? { new_rate: pct(a.new_annual_rate_pct) } : {}), balance_after: inr(c.balance),
      keep_the_emi: c.keepEmi ? { emi: inr(emi), new_tenure: duration(c.keepEmi.months), total_interest: inr(c.keepEmi.interest), ...saved(c.keepEmi.interest),
        ...(c.keepEmi.months <= months ? { finishes_sooner_by: duration(months - c.keepEmi.months) } : { takes_longer_by: duration(c.keepEmi.months - months) }) }
        : { not_possible: 'the old EMI no longer covers the interest' },
      keep_the_tenure: { new_emi: inr(c.keepTenure.emi), [c.keepTenure.emi <= emi ? 'emi_lower_by' : 'emi_higher_by']: inr(Math.abs(emi - c.keepTenure.emi)),
        tenure: duration(months), total_interest: inr(c.keepTenure.interest), ...saved(c.keepTenure.interest) },
    };
    if (a.part_payment && a.invest_instead_pct !== undefined) Object.assign(out, comparison(a, emi, months, c));
  }
  let schedule = base;
  if (a.extra_monthly || a.extra_yearly) {
    schedule = payDown({ principal, ratePct, emi, extraMonthly: a.extra_monthly, extraYearly: a.extra_yearly });
    out.with_extra_payments = { ...(a.extra_monthly ? { extra_monthly: inr(a.extra_monthly) } : {}), ...(a.extra_yearly ? { extra_yearly: inr(a.extra_yearly) } : {}),
      new_tenure: duration(schedule.months), finishes_sooner_by: duration(months - schedule.months), total_interest: inr(schedule.interest),
      interest_saved: inr(base.interest - schedule.interest) };
  }
  if (withRows) {
    Object.assign(out, yearly(schedule.rows.map((r) => ({ year: r.year, principal_paid: inr(r.principal_paid), interest_paid: inr(r.interest_paid), balance: inr(r.balance) }))),
      { rows_show: schedule === base ? 'the original loan, year by year' : 'the loan with the extra payments, year by year' });
  }
  return out;
}

/** All three of principal, tenure and EMI: they must agree. A close EMI is rounding; otherwise the EMI decides the tenure. */
function settle(a, ratePct) {
  const months = termOf(a);
  if (a.principal === undefined || months === undefined || a.emi === undefined) return { args: a };
  const exact = emiFor(a.principal, ratePct, months);
  if (Math.abs(exact - a.emi) / exact < 0.01) return { args: { ...a, emi: undefined } };
  return { args: { ...a, years: undefined, months: undefined },
    note: `${inr(a.principal)} over ${duration(months)} at ${pct(ratePct)} would be an EMI of ${inr(exact)}, not ${inr(a.emi)}: the tenure here follows from the EMI` };
}

export function loan(a) {
  need(a.invest_instead_pct === undefined || a.part_payment, 'invest_instead_pct needs part_payment: the money to prepay or invest');
  need([a.principal, termOf(a), a.emi].filter((v) => v !== undefined).length >= 2, 'give two of: principal, tenure (years and/or months), emi');
  return {
    ...atRates(a.annual_rate_pct, EXAMPLE_RATES, 'annual_rate', (r, withRows) => {
      const { args, note } = settle(a, r);
      return { ...loanAt(args, r, withRows), ...(note ? { note } : {}) };
    }),
    assumptions: ['Monthly payments on a reducing balance at a fixed rate; fees, insurance and prepayment charges are not included.',
      'Banks round the EMI to the rupee, so real totals differ slightly.'],
  };
}
