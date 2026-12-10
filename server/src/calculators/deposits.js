// Fixed and recurring deposits. Compounding is quarterly by default, as Indian banks do it.

const PERIODS = { monthly: 12, quarterly: 4, half_yearly: 2, yearly: 1 };

const factor = (ratePct, years, compounding) => (compounding === 'simple'
  ? 1 + (ratePct / 100) * years
  : (1 + ratePct / 100 / PERIODS[compounding]) ** (PERIODS[compounding] * years));

export function fixedDeposit({ principal, ratePct, years, compounding = 'quarterly' }) {
  const maturity = principal * factor(ratePct, years, compounding);
  return { invested: principal, maturity, interest: maturity - principal };
}

export function recurringDeposit({ monthly, ratePct, months, compounding = 'quarterly' }) {
  let maturity = 0;
  for (let left = months; left > 0; left -= 1) maturity += monthly * factor(ratePct, left / 12, compounding);
  return { invested: monthly * months, maturity, interest: maturity - monthly * months };
}

/** What a yearly rate really pays in a year once compounding is counted. */
export const effectiveRatePct = (ratePct, compounding) => (factor(ratePct, 1, compounding) - 1) * 100;
