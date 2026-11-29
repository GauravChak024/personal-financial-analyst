// spend_summary: money out or in by category, merchant, month or account. Months without spending show as zero.
import { formatInr } from '../../lib/money.js';
import { dateRange, resolveAccounts, resolveCategories } from './filters.js';

const KEYS = {
  category: "COALESCE(c.name, 'Uncategorised')",
  group: "COALESCE(g.name, c.name, 'Uncategorised')",
  merchant: "COALESCE(NULLIF(t.counterparty, ''), '(no counterparty)')",
  month: 'substr(t.date, 1, 7)',
  account: 'a.nickname',
};

function monthsBetween(from, to) {
  const out = [];
  for (let m = from.slice(0, 7); m <= to.slice(0, 7);) {
    out.push(m);
    const [y, mm] = m.split('-').map(Number);
    m = mm === 12 ? `${y + 1}-01` : `${y}-${String(mm + 1).padStart(2, '0')}`;
  }
  return out;
}

export function spendSummary(db, args) {
  const { group_by, direction, include_transfers } = args;
  const range = dateRange(db, args.from, args.to);
  const out = direction !== 'in';
  const where = [out ? 't.amount_paise < 0' : 't.amount_paise > 0'];
  const params = [];
  if (!include_transfers) where.push("t.is_transfer = 0 AND COALESCE(c.kind, 'other') <> 'transfer'");
  if (range.from) { where.push('t.date >= ?'); params.push(range.from); }
  if (range.to) { where.push('t.date <= ?'); params.push(range.to); }
  if (args.categories?.length) {
    const { ids, includeNull } = resolveCategories(db, args.categories);
    where.push(`(t.category_id IN (${ids.map(() => '?').join(',')})${includeNull ? ' OR t.category_id IS NULL' : ''})`);
    params.push(...ids);
  }
  if (args.accounts?.length) {
    const ids = resolveAccounts(db, args.accounts);
    where.push(`t.account_id IN (${ids.map(() => '?').join(',')})`);
    params.push(...ids);
  }
  const key = KEYS[group_by];
  const rows = db.prepare(`SELECT ${key} AS key, SUM(${out ? '-' : ''}t.amount_paise) AS amount_paise, COUNT(*) AS count
    FROM transactions t JOIN accounts a ON a.id = t.account_id
    LEFT JOIN categories c ON c.id = t.category_id LEFT JOIN categories g ON g.id = c.parent_id
    WHERE ${where.join(' AND ')} GROUP BY 1 ORDER BY 2 DESC, 1`).all(...params);

  let result = rows.map((r) => ({ key: r.key, amount_paise: r.amount_paise, amount: formatInr(r.amount_paise), count: r.count }));
  if (group_by === 'month' && range.from && range.to) {
    const byMonth = new Map(result.map((r) => [r.key, r]));
    result = monthsBetween(range.from, range.to)
      .map((m) => byMonth.get(m) ?? { key: m, amount_paise: 0, amount: formatInr(0), count: 0 });
  }
  const total = rows.reduce((s, r) => s + r.amount_paise, 0);
  return {
    group_by, direction: out ? 'out' : 'in', from: range.from, to: range.to, include_transfers,
    filters: { categories: args.categories ?? null, accounts: args.accounts ?? null },
    rows: result, total_paise: total, total: formatInr(total), count: rows.reduce((s, r) => s + r.count, 0),
  };
}
