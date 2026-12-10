// Loans paid monthly on a reducing balance: EMI, tenure, amount, and what a prepayment or a new rate changes.

export const MAX_MONTHS = 1200;
const monthlyRate = (ratePct) => ratePct / 1200;

export function emiFor(principal, ratePct, months) {
  const i = monthlyRate(ratePct);
  return i === 0 ? principal / months : (principal * i) / (1 - (1 + i) ** -months);
}

/** The loan that `emi` pays off in `months`. */
export function principalFor(emi, ratePct, months) {
  const i = monthlyRate(ratePct);
  return i === 0 ? emi * months : (emi * (1 - (1 + i) ** -months)) / i;
}

/** Pay a loan down month by month. null when the payments never clear it. extraYearly comes with every 12th EMI. */
export function payDown({ principal, ratePct, emi, extraMonthly = 0, extraYearly = 0 }) {
  const i = monthlyRate(ratePct);
  let balance = principal, interest = 0, paid = 0, months = 0;
  let year = { interest: 0, principal: 0 };
  const rows = [];
  while (balance > 0.005) {
    if (months >= MAX_MONTHS) return null;
    const due = balance * i;
    const pay = Math.min(balance + due, emi + extraMonthly + ((months + 1) % 12 === 0 ? extraYearly : 0));
    if (pay <= due && extraYearly === 0) return null;   // the payment doesn't even cover the interest
    balance += due - pay;
    interest += due;
    paid += pay;
    months += 1;
    year.interest += due;
    year.principal += pay - due;
    if (months % 12 === 0 || balance <= 0.005) {
      rows.push({ year: Math.ceil(months / 12), principal_paid: year.principal, interest_paid: year.interest, balance: Math.max(0, balance) });
      year = { interest: 0, principal: 0 };
    }
  }
  return { months, interest, paid, rows };
}

/** The balance and the interest paid after `months` EMIs. */
export function balanceAfter(principal, ratePct, emi, months) {
  const i = monthlyRate(ratePct);
  let balance = principal, interest = 0;
  for (let m = 0; m < months && balance > 0; m += 1) {
    const due = balance * i;
    interest += due;
    balance = Math.max(0, balance + due - emi);
  }
  return { balance, interest };
}

/** The same money two ways, compared at the loan's original end: prepay and then invest the EMIs saved, or just invest it. */
export function prepayOrInvest({ emi, lump, monthsLeft, monthsSaved, returnPct }) {
  const i = (1 + returnPct / 100) ** (1 / 12) - 1;
  let prepay = 0;
  for (let m = 0; m < monthsSaved; m += 1) prepay = (prepay + emi) * (1 + i);
  return { prepay, invest: lump * (1 + returnPct / 100) ** (monthsLeft / 12) };
}

/**
 * After some EMIs, pay a lump sum and/or change the rate. Two ways to go on: keep the EMI (ends sooner) or keep the tenure
 * (lower EMI). keepEmi is null if the EMI no longer covers the interest.
 */
export function changeLoan({ principal, ratePct, emi, months, afterMonths = 0, lump = 0, newRatePct = ratePct }) {
  const before = balanceAfter(principal, ratePct, emi, afterMonths);
  const balance = Math.max(0, before.balance - lump);
  const left = months - afterMonths;
  const sooner = balance === 0 ? { months: 0, interest: 0 } : payDown({ principal: balance, ratePct: newRatePct, emi });
  const newEmi = balance === 0 ? 0 : emiFor(balance, newRatePct, left);
  return {
    balanceBefore: before.balance, balance,
    keepEmi: sooner && { emi, months: afterMonths + sooner.months, interest: before.interest + sooner.interest },
    keepTenure: { emi: newEmi, months, interest: before.interest + newEmi * left - balance },
  };
}
