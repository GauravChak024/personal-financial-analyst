// run_sql: one guarded SELECT. Money columns get a rupee text next to them, so the model copies instead of converting.
import { formatInr } from '../../lib/money.js';

/** ['month','spent_paise'] → columns with 'spent' (display) inserted after 'spent_paise'. */
export function withDisplayColumns(columns, rows) {
  const plan = [];   // [index of a paise column, display name]
  columns.forEach((c, i) => {
    if (!/_paise$/i.test(c)) return;
    const base = c.slice(0, -6) || 'amount';
    plan.push([i, columns.includes(base) ? `${base}_inr` : base]);
  });
  if (!plan.length) return { columns, rows };
  const outCols = [];
  columns.forEach((c, i) => { outCols.push(c); const p = plan.find(([j]) => j === i); if (p) outCols.push(p[1]); });
  const display = (v) => (Number.isSafeInteger(v) ? formatInr(v) : null);
  const outRows = rows.map((r) => {
    const o = [];
    r.forEach((v, i) => { o.push(v); if (plan.some(([j]) => j === i)) o.push(display(v)); });
    return o;
  });
  return { columns: outCols, rows: outRows };
}

export async function runSql(runner, { sql }) {
  const r = await runner.run(sql);
  if (r.error) return { error: r.error, sql: r.sql ?? sql, ms: r.ms };
  const { columns, rows } = withDisplayColumns(r.columns, r.rows);
  return { columns, rows, row_count: rows.length, truncated: r.truncated, row_limit: runner.rowLimit, sql: r.sql, ms: r.ms };
}
