// search_transactions: matching rows, with totals over every match and not just the rows shown.
import { formatInr } from '../../lib/money.js';
import { likePattern } from '../../lib/sql.js';
import { dateRange, resolveAccounts, resolveCategories } from './filters.js';

const MAX_ROWS = 500;

/** Banks write "INT.PD", not "savings interest": finding no such words must not become "you earned ₹0". */
function nothingFound(db, text) {
  const words = text.toLowerCase().match(/[a-z]{4,}/g) ?? [];
  const close = db.prepare('SELECT name FROM categories').all().map((c) => c.name).filter((n) => words.some((w) => n.toLowerCase().includes(w)));
  return `No transaction has "${text}" in its details, but that only means the bank used other words. Search again by category` +
    `${close.length ? ` (try ${close.map((n) => `"${n}"`).join(' or ')})` : ''}, without text, before saying there are none.`;
}

export function searchTransactions(db, { text, category, account, ...args }) {
  const given = (v) => (v?.trim() ? v.trim() : null);   // an empty filter is no filter
  args = { ...args, text: given(text), category: given(category), account: given(account) };
  const where = [], params = [];
  if (args.text) {
    where.push(`(t.narration LIKE ? ESCAPE '\\' OR t.counterparty LIKE ? ESCAPE '\\')`);
    params.push(likePattern(args.text), likePattern(args.text));
  }
  if (args.category) {
    const { ids, includeNull } = resolveCategories(db, [args.category]);
    where.push(`(t.category_id IN (${ids.map(() => '?').join(',')})${includeNull ? ' OR t.category_id IS NULL' : ''})`);
    params.push(...ids);
  }
  if (args.account) {
    const ids = resolveAccounts(db, [args.account]);
    where.push(`t.account_id IN (${ids.map(() => '?').join(',')})`);
    params.push(...ids);
  }
  if (args.from || args.to) {
    const r = dateRange(db, args.from, args.to);
    if (args.from) { where.push('t.date >= ?'); params.push(r.from); }
    if (args.to) { where.push('t.date <= ?'); params.push(r.to); }
  }
  if (args.min_paise !== undefined) { where.push('ABS(t.amount_paise) >= ?'); params.push(args.min_paise); }
  if (args.max_paise !== undefined) { where.push('ABS(t.amount_paise) <= ?'); params.push(args.max_paise); }
  if (args.direction) where.push(args.direction === 'out' ? 't.amount_paise < 0' : 't.amount_paise > 0');

  const from = `FROM transactions t JOIN accounts a ON a.id = t.account_id LEFT JOIN categories c ON c.id = t.category_id
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`;
  const order = args.order === 'amount' ? 'ABS(t.amount_paise) DESC, t.date DESC, t.id DESC' : 't.date DESC, t.id DESC';
  const rows = db.prepare(`SELECT t.id, t.date, a.nickname AS account, t.narration, t.counterparty,
      COALESCE(c.name, 'Uncategorised') AS category, t.amount_paise, t.is_transfer
    ${from} ORDER BY ${order} LIMIT ${MAX_ROWS}`).all(...params);
  const tot = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(t.amount_paise), 0) AS net,
      COALESCE(SUM(CASE WHEN t.amount_paise < 0 THEN -t.amount_paise ELSE 0 END), 0) AS out_p,
      COALESCE(SUM(CASE WHEN t.amount_paise > 0 THEN t.amount_paise ELSE 0 END), 0) AS in_p ${from}`).get(...params);

  // the amount filters echoed as display strings, so an answer quotes "₹2,000.00", not the paise it was given
  const filter = {};
  if (args.min_paise !== undefined) filter.min_amount = formatInr(args.min_paise);
  if (args.max_paise !== undefined) filter.max_amount = formatInr(args.max_paise);
  return {
    ...(Object.keys(filter).length ? { filter } : {}),
    rows: rows.map((r) => ({ ...r, amount: formatInr(r.amount_paise), is_transfer: !!r.is_transfer })),
    visible: args.limit,
    count: tot.n,
    ...(args.text && !tot.n ? { note: nothingFound(db, args.text) } : {}),
    total_paise: tot.net, total: formatInr(tot.net),
    out_paise: tot.out_p, out: formatInr(tot.out_p),
    in_paise: tot.in_p, in: formatInr(tot.in_p),
  };
}
