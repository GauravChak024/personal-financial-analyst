// The periods on the dashboard, taken from the data, so it never opens on an empty year.
import { lastDayOf, monthOf, shiftMonth, shiftTaxYear, taxYearOf, taxYearPeriod } from '../lib/dates.js';

const later = (a, b) => (a > b ? a : b);
const earlier = (a, b) => (a < b ? a : b);

/** first/last: the data's first and last day → [{ id, label, from, to }], the default first. */
export function periodsFor(first, last) {
  const clip = (p) => ({ ...p, from: later(p.from, first), to: earlier(p.to, last) });
  const years = [];
  for (let y = taxYearOf(last); taxYearPeriod(y).to >= first; y = shiftTaxYear(y, -1)) {
    years.push({ id: `fy-${y}`, label: `FY ${y}`, ...taxYearPeriod(y) });
  }
  const recent = [3, 6].filter((n) => shiftMonth(monthOf(last), -n) >= monthOf(first))
    .map((n) => ({ id: `${n}m`, label: `Last ${n} months`, from: `${shiftMonth(monthOf(last), 1 - n)}-01`, to: lastDayOf(monthOf(last)) }));
  return [...years, ...recent, { id: 'all', label: 'All data', from: first, to: last }].map(clip);
}
