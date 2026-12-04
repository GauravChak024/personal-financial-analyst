// Which documents are in force on the day a question is about.
import { taxYearOf } from '../lib/dates.js';

/** 'active' | 'expired' | 'upcoming' on `today` (YYYY-MM-DD). */
export function validityOf(d, today) {
  if (d.valid_until && d.valid_until < today) return 'expired';
  if (d.valid_from && d.valid_from > today) return 'upcoming';
  return 'active';
}

/** as_of: '2024' → the whole year, '2024-06-30' → that day, nothing → today. */
function period(asOf, today) {
  if (!asOf) return [today, today];
  return /^\d{4}$/.test(asOf) ? [`${asOf}-01-01`, `${asOf}-12-31`] : [asOf, asOf];
}
const inForce = (d, [from, to]) => (!d.valid_until || d.valid_until >= from) && (!d.valid_from || d.valid_from <= to);

/**
 * Which documents a search leaves out: those not in force, and tax texts of other years while this year has its own.
 * A document asked for by id is always searched.
 */
export function leaveOut(ready, { as_of: asOf, tax_year: taxYear, document_ids: ids } = {}, { today, allYears = false } = {}) {
  if (ids?.length) return { outOfDate: [], otherYears: [] };
  const outOfDate = ready.filter((d) => !inForce(d, period(asOf, today)));
  const current = taxYearOf(today);
  const preferCurrent = !allYears && !taxYear && !asOf && ready.some((d) => d.tax_year === current);
  const otherYears = preferCurrent ? ready.filter((d) => d.tax_year && d.tax_year !== current && !outOfDate.includes(d)) : [];
  return { outOfDate, otherYears };
}
