// The review queue, grouped by counterparty so one decision can fix many rows.
import { likePattern } from '../lib/sql.js';

const MAX_GROUP_ROWS = 5000;

const COLS = `t.id, t.date, t.amount_paise, t.narration, t.channel, t.counterparty, t.upi_handle, t.is_transfer,
  t.category_id, c.name AS category_name, t.category_source, t.confidence, t.reason, t.needs_review,
  a.id AS account_id, a.nickname AS account`;

/** filters: status (review, uncategorised or all), account_id, category_id, source, q, from, to, limit, offset */
export function listQueue(db, f = {}) {
  const where = [], args = [];
  const status = f.status ?? 'review';
  if (status === 'review') where.push('(t.needs_review = 1 OR t.category_id IS NULL)');
  else if (status === 'uncategorised') where.push('t.category_id IS NULL');
  if (f.account_id) { where.push('t.account_id = ?'); args.push(Number(f.account_id)); }
  if (f.category_id) { where.push('t.category_id = ?'); args.push(Number(f.category_id)); }
  if (f.source) { where.push(f.source === 'none' ? 't.category_source IS NULL' : 't.category_source = ?'); if (f.source !== 'none') args.push(f.source); }
  if (f.q) { where.push("t.narration LIKE ? ESCAPE '\\'"); args.push(likePattern(f.q)); }
  if (f.from) { where.push('t.date >= ?'); args.push(String(f.from)); }
  if (f.to) { where.push('t.date <= ?'); args.push(String(f.to)); }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const limit = Math.min(Math.max(Number(f.limit) || 200, 1), MAX_GROUP_ROWS);
  const offset = Math.max(Number(f.offset) || 0, 0);
  const total = db.prepare(`SELECT COUNT(*) AS n FROM transactions t ${w}`).get(...args).n;
  const rows = db.prepare(`SELECT ${COLS} FROM transactions t JOIN accounts a ON a.id = t.account_id
    LEFT JOIN categories c ON c.id = t.category_id ${w} ORDER BY t.date DESC, t.id DESC LIMIT ? OFFSET ?`)
    .all(...args, limit, offset);
  return { total, rows };
}

/** What groups rows: the counterparty, else the UPI handle, else the narration's words without digits. */
function groupKey(t) {
  if (t.counterparty) return { key: `cp:${t.counterparty.toUpperCase()}`, label: t.counterparty, by: 'counterparty' };
  if (t.upi_handle) return { key: `vpa:${t.upi_handle.toLowerCase()}`, label: t.upi_handle, by: 'upi_handle' };
  const words = String(t.narration ?? '').toUpperCase().split(/[\s/-]+/).filter((w) => w && !/\d/.test(w)).slice(0, 3);
  const label = words.join(' ') || '(no narration)';
  return { key: `n:${label}`, label, by: 'narration' };
}

/** Group queue rows: biggest groups first; each with ids, totals, the most common suggestion and a few samples. */
export function groupQueue(rows) {
  const groups = new Map();
  for (const t of rows) {
    const g = groupKey(t);
    if (!groups.has(g.key)) groups.set(g.key, { ...g, ids: [], count: 0, debit_paise: 0, credit_paise: 0, suggestions: new Map(), samples: [] });
    const x = groups.get(g.key);
    x.ids.push(t.id);
    x.count++;
    if (t.amount_paise < 0) x.debit_paise -= t.amount_paise; else x.credit_paise += t.amount_paise;
    if (t.category_id) {
      const s = x.suggestions.get(t.category_id) ?? { category_id: t.category_id, category_name: t.category_name, source: t.category_source, n: 0, confidence: 0 };
      s.n++;
      s.confidence = Math.max(s.confidence, t.confidence ?? 0);
      x.suggestions.set(t.category_id, s);
    }
    if (x.samples.length < 5) x.samples.push(t);
  }
  return [...groups.values()]
    .map(({ suggestions, ...g }) => ({ ...g, suggestion: [...suggestions.values()].sort((a, b) => b.n - a.n)[0] ?? null }))
    .sort((a, b) => b.count - a.count || (b.debit_paise + b.credit_paise) - (a.debit_paise + a.credit_paise));
}
