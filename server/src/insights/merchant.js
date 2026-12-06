// Groups charges by merchant. Words with digits are ignored, so reference numbers don't split one merchant into many.

const clean = (s) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9#]+/g, ' ').trim();

/** The grouping key: the same for every charge of one merchant. */
export function merchantKey(row) {
  const cp = clean(row.counterparty);
  if (cp) return cp;
  return clean(row.narration).split(' ').map((w) => (/\d/.test(w) ? '#' : w)).join(' ');
}

/** What to call the merchant in an answer: the counterparty, else the narration without its numbers. */
export function merchantLabel(row) {
  const cp = String(row.counterparty ?? '').trim();
  if (cp) return cp;
  return merchantKey(row).replace(/(^|\s)#(?=\s|$)/g, ' ').replace(/\s+/g, ' ').trim() || String(row.narration ?? '').trim();
}

/** Money out that counts as spending: not a transfer between your own accounts or a card-bill payment. */
export const isSpend = (row) => row.amount_paise < 0 && !row.is_transfer && row.category_kind !== 'transfer';

/** Rows grouped by merchant key, each group in date order: Map key → { label, rows }. */
export function byMerchant(rows) {
  const groups = new Map();
  for (const r of rows) {
    const k = merchantKey(r);
    if (!groups.has(k)) groups.set(k, { key: k, label: merchantLabel(r), rows: [] });
    groups.get(k).rows.push(r);
  }
  for (const g of groups.values()) g.rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id));
  return groups;
}
