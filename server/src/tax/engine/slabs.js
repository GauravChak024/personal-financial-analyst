// Slab tax: income in paise through a pack's slab list ([{upto (rupees, null = no limit), rate_pct}], ascending).
import { pctOf, toPaise } from './money.js';

/** → { tax, bands: [{ from, upto, rate_pct, taxable, tax }] } (paise; bands with nothing taxed are left out). */
export function slabTax(incomePaise, slabs) {
  const bands = [];
  let lower = 0, tax = 0;
  for (const s of slabs) {
    const upper = s.upto === null ? Infinity : toPaise(s.upto);
    const taxable = Math.max(0, Math.min(incomePaise, upper) - lower);
    if (taxable > 0) {
      const t = pctOf(taxable, s.rate_pct);
      bands.push({ from: lower, upto: upper === Infinity ? null : upper, rate_pct: s.rate_pct, taxable, tax: t });
      tax += t;
    }
    if (incomePaise <= upper) break;
    lower = upper;
  }
  return { tax, bands };
}

/** The basic exemption: the upper bound of the leading 0% slabs, in paise (0 when the first slab is taxed). */
export function basicExemption(slabs) {
  let bound = 0;
  for (const s of slabs) {
    if (s.rate_pct !== 0 || s.upto === null) break;
    bound = toPaise(s.upto);
  }
  return bound;
}

/** The slab list of a regime for an age band (the new regime has one list, the old regime one per age band). */
export function slabsFor(regime, ageBand) {
  return regime.slabs ?? regime.slabs_by_age[ageBand];
}
