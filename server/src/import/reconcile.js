// The check that decides what gets saved: previous balance ± amount must give the printed balance on every row.

/** Statements listed newest first are checked (and stored) oldest first. */
export function chronological(txns) {
  if (txns.length > 1 && txns[0].date > txns.at(-1).date) return { txns: [...txns].reverse(), reversed: true };
  return { txns, reversed: false };
}

/** Debit/credit totals of parsed rows (debits as a positive number). */
export function totals(txns) {
  let debits = 0, credits = 0;
  for (const t of txns) (t.amount_paise < 0 ? (debits -= t.amount_paise) : (credits += t.amount_paise));
  return { count: txns.length, debits_paise: debits, credits_paise: credits, net_paise: credits - debits,
    first_date: txns[0]?.date ?? null, last_date: txns.at(-1)?.date ?? null };
}

/**
 * Check each row against the one before. After a bad row the chain goes on from its printed balance, so it's reported once.
 * method 'none' means there is no balance column and the user must give the totals.
 */
export function reconcile(txns, { opening = null, errors = [] } = {}) {
  const parseFailures = errors.map((e) => ({ line: e.line, page: e.page ?? null, reason: e.reason }));
  if (!txns.length) return { method: 'balance', ok: false, checked: 0, anchor: null, failing: parseFailures, hint: 'no transactions found' };
  if (txns.every((t) => t.balance_paise === null)) {
    return { method: 'none', ok: false, checked: 0, anchor: null, failing: parseFailures,
      hint: 'this export has no running balance: check it against the statement totals' };
  }

  const failing = [...parseFailures];
  let prev = opening ? opening.balance_paise : null;
  let checked = 0, swappedWouldPass = 0;
  for (const t of txns) {
    if (t.balance_paise === null) {
      failing.push(row(t, { reason: 'balance missing' }));
      if (prev !== null) prev += t.amount_paise;   // the next row is checked against the last known balance plus this amount
      continue;
    }
    if (prev === null) { prev = t.balance_paise; continue; }   // first row anchors the chain
    checked++;
    const expected = prev + t.amount_paise;
    if (t.balance_paise !== expected) {
      failing.push(row(t, { reason: 'balance does not follow', expected_balance_paise: expected, diff_paise: t.balance_paise - expected }));
      if (t.balance_paise === prev - t.amount_paise) swappedWouldPass++;
    }
    prev = t.balance_paise;
  }
  const balanceFailures = failing.length - parseFailures.length;
  const hint = balanceFailures && swappedWouldPass === balanceFailures
    ? 'every failing row would pass with debit and credit swapped: the profile probably has them the wrong way round'
    : null;
  return { method: 'balance', ok: failing.length === 0, checked, anchor: opening ? 'opening_row' : 'first_row', failing, hint };
}

function row(t, extra) {
  return { line: t.line, page: t.page ?? null, date: t.date, narration: t.narration, amount_paise: t.amount_paise,
    balance_paise: t.balance_paise, ...extra };
}

/**
 * A card statement has no balances, but its summary prints the totals: if ours appear there, the import is confirmed.
 * A debit total alone only counts with 3 or more rows, so a small number can't match by chance.
 */
export function checkDocumentTotals(txns, documentAmounts) {
  if (!txns.length || !Array.isArray(documentAmounts) || !documentAmounts.length) return null;
  const printed = new Set(documentAmounts);
  const got = totals(txns);
  const debits = got.debits_paise > 0 && printed.has(got.debits_paise);
  const credits = got.credits_paise > 0 && printed.has(got.credits_paise);
  const ok = got.debits_paise > 0 && got.credits_paise > 0 ? debits && credits
    : got.credits_paise === 0 ? debits && txns.length >= 3
      : credits && txns.length >= 3;
  if (!ok) return null;
  return { method: 'document_totals', ok: true, checked: txns.length, anchor: null, failing: [], hint: null,
    totals_check: { ok: true, got, found_in_document: { debits, credits } } };
}

/** Card statements: the user's statement totals must match the parsed rows exactly. */
export function checkTotals(txns, expected) {
  const got = totals(txns);
  const diff = { debits_paise: got.debits_paise - expected.debits_paise, credits_paise: got.credits_paise - expected.credits_paise };
  return { ok: diff.debits_paise === 0 && diff.credits_paise === 0, got, expected, diff };
}
