// The Transactions page: filter, sort and page. Totals cover every match.
import { isDay } from '../lib/dates.js';
import { ValidationError } from '../lib/errors.js';
import { formatInr } from '../lib/money.js';
import { likePattern } from '../lib/sql.js';

const MAX_PAGE = 200;
const SORTS = { newest: 't.date DESC, t.id DESC', oldest: 't.date, t.id', largest: 'ABS(t.amount_paise) DESC, t.date DESC, t.id DESC' };

const given = (v) => v !== undefined && v !== null && v !== '';

function wholeNumber(name, v, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new ValidationError(`${name}: a whole number from ${min}${max < Number.MAX_SAFE_INTEGER ? ` to ${max}` : ''}`);
  return n;
}
function day(name, v) {
  if (!isDay(v)) throw new ValidationError(`${name}: a date as YYYY-MM-DD`);
  return String(v);
}
function rupees(name, v) {
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(String(v))) throw new ValidationError(`${name}: an amount in rupees, like 2500 or 99.50`);
  return Math.round(Number(v) * 100);
}
function oneOf(name, v, allowed) {
  if (!allowed.includes(v)) throw new ValidationError(`${name}: one of ${allowed.join(', ')}`);
  return v;
}

/** The WHERE clause for the filters given: q, account_id, category_id (a group brings its categories; "none"), from, to, min, max, direction, transfers. */
function conditions(db, f) {
  const where = [], args = [];
  const add = (sql, ...values) => { where.push(sql); args.push(...values); };
  if (given(f.q)) {
    const like = likePattern(String(f.q).slice(0, 100));
    add(`(t.narration LIKE ? ESCAPE '\\' OR t.counterparty LIKE ? ESCAPE '\\')`, like, like);
  }
  if (given(f.account_id)) add('t.account_id = ?', wholeNumber('account_id', f.account_id));
  if (f.category_id === 'none') add(`(t.category_id IS NULL OR t.category_id = (SELECT id FROM categories WHERE system_key = 'uncategorised'))`);
  else if (given(f.category_id)) {
    const id = wholeNumber('category_id', f.category_id);
    add('t.category_id IN (SELECT id FROM categories WHERE id = ? OR parent_id = ?)', id, id);
  }
  if (given(f.from)) add('t.date >= ?', day('from', f.from));
  if (given(f.to)) add('t.date <= ?', day('to', f.to));
  if (given(f.min)) add('ABS(t.amount_paise) >= ?', rupees('min', f.min));
  if (given(f.max)) add('ABS(t.amount_paise) <= ?', rupees('max', f.max));
  if (given(f.direction)) add(oneOf('direction', f.direction, ['out', 'in']) === 'out' ? 't.amount_paise < 0' : 't.amount_paise > 0');
  if (given(f.transfers) && oneOf('transfers', f.transfers, ['show', 'hide', 'only']) !== 'show') {
    const own = `(t.is_transfer = 1 OR COALESCE(c.kind, 'other') = 'transfer')`;
    add(f.transfers === 'only' ? own : `NOT ${own}`);
  }
  return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', args };
}

/** → { total, out_paise, out, in_paise, in, limit, offset, rows } */
export function listTransactions(db, f = {}) {
  const { sql, args } = conditions(db, f);
  const limit = given(f.limit) ? wholeNumber('limit', f.limit, { max: MAX_PAGE }) : 50;
  const offset = given(f.offset) ? wholeNumber('offset', f.offset, { min: 0 }) : 0;
  const order = SORTS[given(f.sort) ? oneOf('sort', f.sort, Object.keys(SORTS)) : 'newest'];
  const from = `FROM transactions t JOIN accounts a ON a.id = t.account_id LEFT JOIN categories c ON c.id = t.category_id ${sql}`;
  const sum = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN t.amount_paise < 0 THEN -t.amount_paise END), 0) AS out_p,
    COALESCE(SUM(CASE WHEN t.amount_paise > 0 THEN t.amount_paise END), 0) AS in_p ${from}`).get(...args);
  const rows = db.prepare(`SELECT t.id, t.date, a.nickname AS account, t.narration, t.counterparty, t.channel, t.category_id,
      COALESCE(c.name, 'Uncategorised') AS category, t.category_source, t.needs_review, t.is_transfer, t.amount_paise, t.balance_paise
    ${from} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...args, limit, offset);
  return { total: sum.n, out_paise: sum.out_p, out: formatInr(sum.out_p), in_paise: sum.in_p, in: formatInr(sum.in_p), limit, offset,
    rows: rows.map((r) => ({ ...r, is_transfer: !!r.is_transfer, needs_review: !!r.needs_review, amount: formatInr(r.amount_paise) })) };
}
