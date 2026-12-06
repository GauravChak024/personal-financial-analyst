// Possible duplicate charges and unusually large amounts, judged against the same merchant or category.
import { median, robustZ } from './stats.js';
import { daysBetween } from '../lib/dates.js';
import { formatInr } from '../lib/money.js';
import { byMerchant, isSpend, merchantKey } from './merchant.js';

const DUPLICATE_DAYS = 2;
const REFUND_DAYS = 30;          // a credit of the same amount from the merchant within 30 days reverses a duplicate
const MERCHANT_HISTORY = 3;      // other charges needed to judge a merchant against itself
const MERCHANT_FACTOR = 3;
const CATEGORY_MIN = 8;          // charges needed in a category for a z-score to mean anything
const Z_LIMIT = 3.5;
const UNUSUAL_KINDS = new Set(['expense', 'other']);   // investments (a yearly PPF deposit) are not unusual spending

const inRange = (d, from, to) => (!from || d >= from) && (!to || d <= to);
const round1 = (x) => Math.round(x * 10) / 10;

/** Clusters of equal charges at one merchant within DUPLICATE_DAYS of each other, not reversed by a refund. */
export function findDuplicates(rows, { from = null, to = null } = {}) {
  const credits = rows.filter((r) => r.amount_paise > 0 && !r.is_transfer);
  const out = [];
  for (const group of byMerchant(rows.filter(isSpend)).values()) {
    const byAmount = new Map();
    for (const r of group.rows) (byAmount.get(r.amount_paise) ?? byAmount.set(r.amount_paise, []).get(r.amount_paise)).push(r);
    for (const [amount, charges] of byAmount) {
      let cluster = [charges[0]];
      const flush = () => {
        if (cluster.length < 2 || !inRange(cluster[0].date, from, to)) return;
        const refunds = credits.filter((c) => c.amount_paise === -amount && merchantKey(c) === group.key
          && daysBetween(cluster[0].date, c.date) >= 0 && daysBetween(cluster.at(-1).date, c.date) <= REFUND_DAYS);
        if (refunds.length >= cluster.length - 1) return;
        const each = formatInr(-amount);
        out.push({
          type: 'duplicate', merchant: group.label, date: cluster[0].date, amount_paise: -amount, amount: each,
          count: cluster.length,
          reason: `${cluster.length} charges of ${each} at ${group.label} within ${DUPLICATE_DAYS} days ` +
            `(${[...new Set(cluster.map((c) => c.date))].join(', ')}), same merchant and amount, no matching refund`,
          evidence_txn_ids: cluster.map((c) => c.id),
        });
      };
      for (const r of charges.slice(1)) {
        if (daysBetween(cluster.at(-1).date, r.date) <= DUPLICATE_DAYS) cluster.push(r);
        else { flush(); cluster = [r]; }
      }
      flush();
    }
  }
  return out;
}

/** Charges far above the merchant's own usual amount, or (little merchant history) far above their category's. */
export function findUnusual(rows, { from = null, to = null } = {}) {
  const spend = rows.filter((r) => isSpend(r) && UNUSUAL_KINDS.has(r.category_kind));
  const merchants = byMerchant(spend);
  const byCategory = new Map();
  for (const r of spend) (byCategory.get(r.category) ?? byCategory.set(r.category, []).get(r.category)).push(-r.amount_paise);

  const out = [];
  for (const r of spend) {
    if (!inRange(r.date, from, to)) continue;
    const paise = -r.amount_paise;
    const group = merchants.get(merchantKey(r));
    const others = group.rows.filter((o) => o.id !== r.id).map((o) => -o.amount_paise);
    const base = { type: 'unusual_amount', merchant: group.label, category: r.category, date: r.date,
      amount_paise: paise, amount: formatInr(paise), evidence_txn_ids: [r.id] };
    if (others.length >= MERCHANT_HISTORY) {
      const usual = Math.round(median(others));
      if (paise > MERCHANT_FACTOR * usual) {
        out.push({ ...base, usual_paise: usual, usual: formatInr(usual), times_usual: round1(paise / usual),
          reason: `${formatInr(paise)} is ${round1(paise / usual)}× the usual ${formatInr(usual)} at ${group.label} ` +
            `(median of its ${others.length} other charges)` });
      }
      continue;
    }
    const values = byCategory.get(r.category);
    if (values.length < CATEGORY_MIN) continue;
    const z = robustZ(paise, values);
    if (z !== null && z > Z_LIMIT) {
      const usual = Math.round(median(values));
      out.push({ ...base, usual_paise: usual, usual: formatInr(usual), z_score: round1(z),
        reason: `${formatInr(paise)} is far above the usual ${formatInr(usual)} for ${r.category} ` +
          `(robust z-score ${round1(z)} over ${values.length} charges)` });
    }
  }
  return out;
}

/** Both kinds, newest first. from/to limit which charges are reported; the history used to judge them is all of rows. */
export function detectAnomalies(rows, range = {}) {
  return [...findDuplicates(rows, range), ...findUnusual(rows, range)]
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}
