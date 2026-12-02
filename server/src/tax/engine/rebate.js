// The section 87A rebate, with marginal relief just above its limit.
import { sum, toPaise } from './money.js';

/** → { eligible, rebate, relief } in paise. specialItems: from specialTax(). */
export function rebate87A(rule, totalIncome, slabTaxPaise, specialItems) {
  const eligible = slabTaxPaise + sum(specialItems.filter((i) => !rule.not_against.includes(i.head)).map((i) => i.tax));
  const limit = toPaise(rule.max_total_income);
  if (totalIncome <= limit) return { eligible, rebate: Math.min(eligible, toPaise(rule.max_rebate)), relief: 0 };
  if (!rule.marginal_relief) return { eligible, rebate: 0, relief: 0 };
  return { eligible, rebate: 0, relief: Math.max(0, eligible - (totalIncome - limit)) };
}
