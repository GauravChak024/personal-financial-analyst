// In-hand pay for a salary, and the salary needed for a wanted in-hand pay, found by trying salaries on the tax engine.
import { calc } from './engine/calc.js';

export const PAYROLL_DEFAULTS = {
  employee_pf_monthly: 1800,      // 12% of the ₹15,000 EPF wage ceiling: the usual minimum
  professional_tax_monthly: 200,  // a common state rate (about ₹2,400–2,500 a year); 0 in states without it
};

export function assumptions(payroll, given) {
  const out = ['Gross salary is what the employer pays you in the year; a CTC that includes employer PF, gratuity or ' +
    'insurance is higher than the gross salary.'];
  if (!given.employee_pf_monthly) out.push(`Employee PF assumed at ₹${payroll.employee_pf_monthly.toLocaleString('en-IN')} a month (12% of the ₹15,000 wage ceiling); 12% of a full basic pay is often much more.`);
  if (!given.professional_tax_monthly) out.push(`Professional tax assumed at ₹${payroll.professional_tax_monthly.toLocaleString('en-IN')} a month (state rules differ).`);
  out.push('Monthly figures are the year divided by 12; bonuses and the employer\'s TDS spread make real months uneven.');
  return out;
}

/** One regime at one gross salary → { result (calc), take_home: {…rupees} }. */
export function takeHomeAt(pack, input, regime, gross, payroll) {
  const pfYear = payroll.employee_pf_monthly * 12;
  const ptYear = payroll.professional_tax_monthly * 12;
  const result = calc(pack, { ...input, regime, salary: { ...(input.salary ?? {}), gross, professional_tax: ptYear } });
  const inHandYear = gross - result.total_tax - pfYear - ptYear;
  return { result, take_home: { gross_salary: gross, income_tax: result.total_tax, employee_pf: pfYear, professional_tax: ptYear,
    in_hand_annual: inHandYear, in_hand_monthly: Math.round((inHandYear / 12) * 100) / 100 } };
}

/** The lowest whole-rupee gross whose monthly in-hand is at least `target` (one regime). */
export function solveGross(pack, input, regime, target, payroll) {
  const monthly = (g) => takeHomeAt(pack, input, regime, g, payroll).take_home.in_hand_monthly;
  let lo = 0, hi = Math.max(1, target * 12);
  while (monthly(hi) < target) {
    hi *= 2;
    if (hi > 1e10) throw new Error('no salary up to ₹1,000 crore gives that take-home');
  }
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (monthly(mid) >= target) hi = mid; else lo = mid;
  }
  return hi;
}
