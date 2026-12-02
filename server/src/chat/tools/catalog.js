// get_schema, list_categories and list_accounts: what the model needs to know before it writes SQL.
import { taxYearOf, taxYearPeriod } from '../../lib/dates.js';
import { formatInr } from '../../lib/money.js';
import { AGENT_VIEWS } from '../sql-policy.js';

const VIEW_NOTES = {
  v_transactions: 'One row per transaction. amount_paise is signed: negative = money out (on a card, a charge), ' +
    'positive = money in. is_transfer = 1 for money between your own accounts (not spending). category / ' +
    'category_group / category_kind come from categorisation; NULL category = not categorised yet.',
  v_monthly_category: 'Spend per month (YYYY-MM) and category, transfers left out. Every month from the first to ' +
    'the last month with data is present for every category (zero-filled). Best for trends and month-by-month ' +
    'comparisons.',
  v_merchants: 'Spend per counterparty (merchant or person) and category, transfers left out, with first and last date.',
  v_accounts: 'Your accounts with their data range, transaction_count and latest printed balance (balance_paise; ' +
    'NULL for card exports without a running balance).',
  v_capital_gains: 'One row per capital-gains lot (shares from a broker P&L, mutual funds matched FIFO from a CAS) with ' +
    'tax_year, term (short/long), head (stcg_111a, ltcg_112a, stcg_slab, ltcg_other), section and gain_paise after ' +
    'grandfathering. Per lot only: for taxable totals after set-off and the 112A exemption use the capital_gains tool.',
  v_holdings: 'Mutual-fund and demat holdings as of the latest CAS: units, valuation_paise, cost_paise (FIFO, when ' +
    'known), unrealised_paise.',
};

export const EXAMPLE_SQL = [
  { question: 'Food delivery spend per month in 2026',
    sql: "SELECT month, out_paise FROM v_monthly_category WHERE category = 'Food delivery' AND month LIKE '2026-%' ORDER BY month" },
  { question: 'Top 5 merchants by money spent',
    sql: 'SELECT counterparty, SUM(out_paise) AS spent_paise FROM v_merchants GROUP BY counterparty ORDER BY spent_paise DESC LIMIT 5' },
  { question: 'Every Netflix charge',
    sql: "SELECT date, account, narration, amount_paise FROM v_transactions WHERE narration LIKE '%netflix%' ORDER BY date" },
  { question: 'Month with the highest total spending',
    sql: 'SELECT month, SUM(out_paise) AS spent_paise FROM v_monthly_category GROUP BY month ORDER BY spent_paise DESC LIMIT 1' },
];

export function listCategories(db) {
  const rows = db.prepare(`SELECT c.name, p.name AS grp, c.kind,
      EXISTS (SELECT 1 FROM categories k WHERE k.parent_id = c.id) AS is_group
    FROM categories c LEFT JOIN categories p ON p.id = c.parent_id ORDER BY COALESCE(p.name, c.name), c.parent_id IS NOT NULL, c.name`).all();
  return {
    rows: rows.filter((r) => !r.is_group).map((r) => ({ name: r.name, group: r.grp ?? r.name, kind: r.kind })),
    groups: rows.filter((r) => r.is_group).map((r) => r.name),
  };
}

export function listAccounts(db) {
  const rows = db.prepare('SELECT * FROM v_accounts ORDER BY id').all();
  return { rows: rows.map((a) => ({ ...a, balance: formatInr(a.balance_paise) })) };
}

export function getSchema(db, { today }) {
  const views = AGENT_VIEWS.map((v) => ({
    name: v,
    about: VIEW_NOTES[v],
    columns: db.prepare(`SELECT name FROM pragma_table_info(?)`).all(v).map((c) => c.name),
  }));
  const range = db.prepare('SELECT MIN(date) AS first_date, MAX(date) AS last_date, COUNT(*) AS transactions FROM transactions').get();
  const cats = listCategories(db).rows;
  const byGroup = {};
  for (const c of cats) (byGroup[c.group] ??= []).push(c.name);
  return {
    views,
    categories_by_group: byGroup,
    accounts: listAccounts(db).rows.map(({ id, bank, type, nickname, last4 }) => ({ id, bank, type, nickname, last4 })),
    data: range,
    today,
    financial_year: { label: taxYearOf(today), ...taxYearPeriod(taxYearOf(today)), note: 'Indian financial year: April to March' },
    money: 'Money columns are integer paise (₹1 = 100 paise). In run_sql, name money results *_paise and a rupee string is added.',
    examples: EXAMPLE_SQL,
  };
}
