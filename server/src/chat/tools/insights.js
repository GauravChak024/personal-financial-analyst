// The spending review, subscriptions and anomalies as chat tools. The detection is in insights/.
import { ToolError } from '../../lib/errors.js';
import { detectAnomalies } from '../../insights/anomalies.js';
import { lastFullMonth, spendingReview } from '../../insights/review.js';
import { loadInsightRows } from '../../insights/rows.js';
import { detectSubscriptions } from '../../insights/subscriptions.js';
import { dateRange } from './filters.js';

const SUBSCRIPTIONS_NOTE = 'kind "subscription" = the Subscriptions category; "recurring" = other regular payments ' +
  '(rent, EMI, SIP). "active" and "next_expected" are judged on as_of, the last day of your data.';

function rowsOrFail(db) {
  const rows = loadInsightRows(db);
  if (!rows.length) throw new ToolError('there are no transactions yet: import a statement first');
  return rows;
}

export function spendingReviewTool(db, args) {
  const rows = rowsOrFail(db);
  const first = rows[0].date.slice(0, 7), last = rows.at(-1).date;
  if (args.period && (args.period < first || args.period > last.slice(0, 7))) {
    throw new ToolError(`period ${args.period} is outside your data (${first} to ${last.slice(0, 7)})`);
  }
  if (!args.period && lastFullMonth(last) < first) throw new ToolError('your data does not cover a full month yet');
  return spendingReview(rows, { period: args.period ?? null, compareMonths: args.compare_months,
    subscriptions: detectSubscriptions(rows) });
}

export function subscriptionsTool(db, args) {
  const out = detectSubscriptions(rowsOrFail(db));
  const keep = (list) => (args.active_only ? list.filter((s) => s.active) : list);
  const { subscriptions, possibly_yearly, ...totals } = out;
  return { ...totals, rows: keep(subscriptions), possibly_yearly: keep(possibly_yearly), note: SUBSCRIPTIONS_NOTE };
}

export function anomaliesTool(db, args) {
  const range = dateRange(db, args.from, args.to);
  const found = detectAnomalies(rowsOrFail(db), range);
  return {
    from: range.from, to: range.to,
    rows: found,
    duplicates: found.filter((a) => a.type === 'duplicate').length,
    unusual_amounts: found.filter((a) => a.type === 'unusual_amount').length,
    note: found.length ? 'Possible problems to check, not verdicts.' : 'No duplicate charges or unusual amounts found in this range.',
  };
}
