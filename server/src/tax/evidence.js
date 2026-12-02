// What the tax check reads from the database: Form 16s and the transactions that matter for tax.
import { taxYearPeriod } from '../lib/dates.js';

const DEPOSIT = /\b(fd|td|tdr|rd|term ?dep\w*|fixed ?dep\w*|recurring ?dep\w*|deposit)\b/i;
const DIVIDEND = /dividend|\bdiv\b|\bdiv[.\-/]/i;
const NPS = /\bnps\b|\bpran\b|national pension/i;
const TAX_PAID = /advance ?tax|self ?assess|itns ?28|challan ?280|\b280\b/i;

/** Transactions of a year: [{ id, date, amount_paise, narration, category }] for the given category names. */
function txns(db, year, categories, direction) {
  const { from, to } = taxYearPeriod(year);
  const rows = db.prepare(`SELECT t.id, t.date, t.amount_paise, t.narration, c.name AS category
    FROM transactions t LEFT JOIN categories c ON c.id = t.category_id
    WHERE t.date BETWEEN ? AND ? AND t.is_transfer = 0 AND ${direction === 'in' ? 't.amount_paise > 0' : 't.amount_paise < 0'}
    ORDER BY t.date, t.id`).all(from, to);
  return categories ? rows.filter((r) => categories.includes(r.category)) : rows;
}

const total = (rows) => rows.reduce((a, r) => a + Math.abs(r.amount_paise), 0);
const group = (rows) => ({ amount_paise: total(rows), txn_ids: rows.map((r) => r.id) });

/** Everything the transactions say about a tax year. Amounts are positive paise. */
export function transactionEvidence(db, year) {
  const interest = txns(db, year, ['Interest'], 'in');
  const credits = txns(db, year, null, 'in').filter((r) => r.category !== 'Interest' && r.category !== 'Salary');
  const taxSaving = txns(db, year, ['Tax-saving investments'], 'out');
  return {
    savings_interest: group(interest.filter((r) => !DEPOSIT.test(r.narration))),
    deposit_interest: group(interest.filter((r) => DEPOSIT.test(r.narration))),
    dividends: group(credits.filter((r) => DIVIDEND.test(r.narration))),
    tax_saving: group(taxSaving.filter((r) => !NPS.test(r.narration))),
    nps: group(taxSaving.filter((r) => NPS.test(r.narration))),
    health_insurance: group(txns(db, year, ['Insurance-Health'], 'out')),
    rent: group(txns(db, year, ['Rent'], 'out')),
    emi: group(txns(db, year, ['EMI'], 'out')),
    tax_paid: group(txns(db, year, ['Taxes'], 'out').filter((r) => TAX_PAID.test(r.narration))),
  };
}
