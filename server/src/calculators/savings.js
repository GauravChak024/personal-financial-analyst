// What the user saves in an average month. Money moved into investments counts as saved, not spent.
import { lastDayOf, monthOf, shiftMonth } from '../lib/dates.js';
import { lastFullMonth } from '../insights/review.js';

const FULL_FROM_DAY = 5;   // data starting on the 1st–5th covers that month well enough to count

/** rows: loadInsightRows(db). → { average_paise, from, to, months } or null when no full month is covered. */
export function averageSavings(rows, { lastMonths = 6 } = {}) {
  if (!rows.length) return null;
  const firstDay = rows[0].date;
  const firstMonth = Number(firstDay.slice(8, 10)) <= FULL_FROM_DAY ? monthOf(firstDay) : shiftMonth(monthOf(firstDay), 1);
  const to = lastFullMonth(rows.at(-1).date);
  const from = [firstMonth, shiftMonth(to, 1 - lastMonths)].sort().at(-1);
  if (from > to) return null;
  let months = 1;
  while (shiftMonth(from, months - 1) < to) months += 1;
  const net = rows.filter((r) => !r.is_transfer && r.category_kind !== 'investment' && r.date >= `${from}-01` && r.date <= lastDayOf(to))
    .reduce((s, r) => s + r.amount_paise, 0);
  return { average_paise: Math.round(net / months), from, to, months };
}
