// The transactions the detectors work on.

export function loadInsightRows(db) {
  return db.prepare(`SELECT t.id, t.date, t.amount_paise, t.narration, t.counterparty, t.is_transfer,
      COALESCE(c.name, 'Uncategorised') AS category, COALESCE(c.kind, 'other') AS category_kind
    FROM transactions t LEFT JOIN categories c ON c.id = t.category_id ORDER BY t.date, t.id`).all()
    .map((r) => ({ ...r, is_transfer: !!r.is_transfer }));
}
