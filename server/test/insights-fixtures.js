// Test helpers: the made-up year as rows for the insight detectors.
import { truth } from './import-fixtures.js';

const KIND = { Transfer: 'transfer', 'Credit card bill': 'transfer', Salary: 'income', Interest: 'income',
  'Other income': 'income', 'Refunds & cashback': 'income', 'Tax-saving investments': 'investment', Investments: 'investment',
  Uncategorised: 'other' };

export const kindOf = (category) => KIND[category] ?? 'expense';

/** The synthetic year as insight rows; ids are the truth's txn ids (T00001 …). */
export function syntheticRows() {
  return truth().map((t) => ({
    id: t.txn_id, date: t.when.slice(0, 10), amount_paise: t.amount_paise, narration: t.narration,
    counterparty: t.channel === 'CARD' ? null : t.counterparty, is_transfer: t.is_transfer,
    category: t.category, category_kind: kindOf(t.category),
  }));
}

let seq = 0;
/** One hand-made row: row('2026-01-05', -64900, 'NETFLIX.COM', 'Subscriptions'). */
export function row(date, paise, narration, category = 'Shopping', extra = {}) {
  return { id: ++seq, date, amount_paise: paise, narration, counterparty: null, is_transfer: false, category,
    category_kind: kindOf(category), ...extra };
}

/** n monthly charges from a start date on the same day of the month. */
export function monthly(start, n, paise, narration, category = 'Subscriptions') {
  const [y, m, d] = start.split('-').map(Number);
  return Array.from({ length: n }, (_, i) => {
    const t = new Date(Date.UTC(y, m - 1 + i, d));
    return row(t.toISOString().slice(0, 10), paise, narration, category);
  });
}
