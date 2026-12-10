// SIPs, lump sums and goals. Same conventions as Indian SIP calculators: the SIP is paid at the start of the month and
// grows at the yearly rate ÷ 12; a lump sum compounds yearly.

export const MAX_MONTHS = 1200;   // 100 years: a goal not reached by then is "never" at this pace

const monthlyRate = (ratePct) => ratePct / 1200;
const lumpAt = (lump, ratePct, months) => lump * (1 + ratePct / 100) ** (months / 12);
const instalment = (monthly, stepUpPct, month) => monthly * (1 + stepUpPct / 100) ** Math.floor(month / 12);

/** Grow a plan for `months` → { invested, value, gains, rows: one per year {year, invested, value} }. */
export function project({ monthly = 0, lumpSum = 0, ratePct, months, stepUpPct = 0 }) {
  const i = monthlyRate(ratePct);
  let sip = 0, invested = lumpSum;
  const rows = [];
  for (let m = 0; m < months; m += 1) {
    const pay = instalment(monthly, stepUpPct, m);
    sip = (sip + pay) * (1 + i);
    invested += pay;
    if ((m + 1) % 12 === 0 || m + 1 === months) {
      rows.push({ year: Math.ceil((m + 1) / 12), invested, value: sip + lumpAt(lumpSum, ratePct, m + 1) });
    }
  }
  const value = sip + lumpAt(lumpSum, ratePct, months);
  return { invested, value, gains: value - invested, rows };
}

/** The first month's SIP that grows to `target` in `months`, after what `lumpSum` (already saved) grows to. */
export function sipNeeded({ target, months, ratePct, lumpSum = 0, stepUpPct = 0 }) {
  const gap = target - lumpAt(lumpSum, ratePct, months);
  if (gap <= 0) return 0;
  return gap / project({ monthly: 1, ratePct, months, stepUpPct }).value;   // the value is linear in the SIP
}

/** Months until the plan is worth `target` (which itself rises with inflationPct, if given); null = not in 100 years. */
export function monthsToReach({ target, monthly, ratePct, lumpSum = 0, stepUpPct = 0, inflationPct = 0 }) {
  const goalAt = (m) => target * (1 + inflationPct / 100) ** (m / 12);
  if (lumpSum >= target) return 0;
  const i = monthlyRate(ratePct);
  let sip = 0;
  for (let m = 0; m < MAX_MONTHS; m += 1) {
    sip = (sip + instalment(monthly, stepUpPct, m)) * (1 + i);
    if (sip + lumpAt(lumpSum, ratePct, m + 1) >= goalAt(m + 1) - 1e-6) return m + 1;
  }
  return null;
}
