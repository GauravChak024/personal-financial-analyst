// The dashboard's numbers, from the same functions as the chat tools, so the two can't disagree.
import { ValidationError } from '../lib/errors.js';
import { formatInr } from '../lib/money.js';
import { spendSummary } from '../chat/tools/spend.js';
import { loadInsightRows } from '../insights/rows.js';
import { detectSubscriptions } from '../insights/subscriptions.js';
import { periodsFor } from './periods.js';

const TOP_MERCHANTS = 10;
const money = (paise) => ({ paise, text: formatInr(paise) });

export function dashboardSummary(db, { period = null } = {}) {
  const range = db.prepare('SELECT MIN(date) AS first, MAX(date) AS last FROM transactions').get();
  if (!range.first) return { empty: true, periods: [] };
  const periods = periodsFor(range.first, range.last);
  const chosen = period ? periods.find((p) => p.id === period) : periods[0];
  if (!chosen) throw new ValidationError(`period: one of ${periods.map((p) => p.id).join(', ')}`);

  const sum = (group_by, direction, more = {}) => spendSummary(db, { group_by, direction, include_transfers: false, from: chosen.from, to: chosen.to, ...more });
  const out = sum('month', 'out'), income = sum('month', 'in');
  const categories = sum('category', 'out').rows;
  const info = new Map(db.prepare('SELECT id, name, kind FROM categories').all().map((c) => [c.name, c]));
  const invested = categories.filter((c) => info.get(c.key)?.kind === 'investment').reduce((s, c) => s + c.amount_paise, 0);
  const kept = income.total_paise - out.total_paise;
  const subs = detectSubscriptions(loadInsightRows(db));

  return {
    empty: false, data: range, periods, period: chosen,
    totals: { in: money(income.total_paise), out: money(out.total_paise), invested: money(invested), kept: money(kept) },
    months: out.rows.map((r, i) => ({ month: r.key, out_paise: r.amount_paise, out: r.amount, in_paise: income.rows[i].amount_paise, in: income.rows[i].amount })),
    categories: categories.map((c) => ({ category: c.key, category_id: info.get(c.key)?.id ?? null, amount_paise: c.amount_paise, amount: c.amount, count: c.count,
      share_pct: out.total_paise ? Math.round((c.amount_paise / out.total_paise) * 1000) / 10 : 0 })),
    merchants: sum('merchant', 'out').rows.slice(0, TOP_MERCHANTS).map((m) => ({ merchant: m.key, amount_paise: m.amount_paise, amount: m.amount, count: m.count })),
    subscriptions: { as_of: subs.as_of, monthly: subs.subscriptions_monthly, recurring_monthly: subs.recurring_monthly,
      rows: subs.subscriptions.filter((s) => s.active).map((s) => ({ merchant: s.merchant, kind: s.kind, interval: s.interval, typical: s.typical,
        monthly: s.monthly, monthly_paise: s.monthly_paise, next_expected: s.next_expected, price_rise: s.price_rise })) },
  };
}
