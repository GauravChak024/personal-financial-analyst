// One month's spending against the user's own average. Only changes above ₹500 and 20% are worth a mention.
import { lastDayOf, monthOf, shiftMonth } from '../lib/dates.js';
import { formatInr } from '../lib/money.js';
import { byMerchant, isSpend, merchantKey } from './merchant.js';

const FLOOR_PAISE = 500_00;
const FLOOR_PCT = 20;
const DEFAULT_COMPARE = 6;

/** The latest month that the data covers to its last day: data ending 2026-03-31 → '2026-03', 2026-03-15 → '2026-02'. */
export function lastFullMonth(asOf) {
  const m = monthOf(asOf);
  return asOf === lastDayOf(m) ? m : shiftMonth(m, -1);
}

const pct = (change, base) => (base > 0 ? Math.round((change / base) * 1000) / 10 : null);
const signed = (paise) => `${paise >= 0 ? '+' : '-'}${formatInr(Math.abs(paise))}`;

function sentence(c, period, months) {
  const change = c.change_pct === null ? 'new this month' : `${signed(c.change_paise)}, ${c.change_pct > 0 ? '+' : ''}${c.change_pct}%`;
  return `${c.category}: ${c.amount} in ${period} vs an average of ${c.average} over the previous ${months} ` +
    `month${months === 1 ? '' : 's'} (${change})`;
}

/** period: a month, by default the last full one. compareMonths: how many months before it make the average. */
export function spendingReview(rows, { period = null, compareMonths = DEFAULT_COMPARE, asOf = null, subscriptions = null } = {}) {
  const lastDay = asOf ?? rows.reduce((m, r) => (r.date > m ? r.date : m), '');
  const firstMonth = monthOf(rows.reduce((m, r) => (!m || r.date < m ? r.date : m), ''));
  const month = period ?? lastFullMonth(lastDay);
  const baseline = Array.from({ length: compareMonths }, (_, i) => shiftMonth(month, -(i + 1))).filter((m) => m >= firstMonth);

  const spend = rows.filter(isSpend);
  const cats = new Map();
  const cat = (name) => cats.get(name) ?? cats.set(name, { now: 0, before: 0, ids: [] }).get(name);
  for (const r of spend) {
    const m = monthOf(r.date);
    if (m === month) { cat(r.category).now -= r.amount_paise; cat(r.category).ids.push(r.id); }
    else if (baseline.includes(m)) cat(r.category).before -= r.amount_paise;
  }

  const n = baseline.length;
  const rowsOut = [...cats.entries()].map(([category, c]) => {
    const average = n ? Math.round(c.before / n) : 0;
    const change = c.now - average;
    const changePct = pct(change, average);
    const observation = n > 0 && Math.abs(change) >= FLOOR_PAISE && (changePct === null || Math.abs(changePct) >= FLOOR_PCT);
    return { category, amount_paise: c.now, amount: formatInr(c.now), average_paise: average, average: formatInr(average),
      change_paise: change, change: signed(change), change_pct: changePct, observation, evidence_txn_ids: c.ids };
  }).sort((a, b) => Math.abs(b.change_paise) - Math.abs(a.change_paise) || a.category.localeCompare(b.category));

  // New = never paid before this month (with no earlier data at all, nothing counts as new).
  const before = spend.filter((r) => r.date < `${month}-01`);
  const seen = new Set(before.map(merchantKey));
  const newMerchants = (before.length ? [...byMerchant(spend.filter((r) => monthOf(r.date) === month)).values()] : [])
    .filter((g) => !seen.has(g.key))
    .map((g) => {
      const paise = g.rows.reduce((s, r) => s - r.amount_paise, 0);
      return { merchant: g.label, amount_paise: paise, amount: formatInr(paise), count: g.rows.length,
        evidence_txn_ids: g.rows.map((r) => r.id) };
    })
    .sort((a, b) => b.amount_paise - a.amount_paise);

  const total = rowsOut.reduce((s, c) => s + c.amount_paise, 0);
  const totalAvg = rowsOut.reduce((s, c) => s + c.average_paise, 0);
  const subs = subscriptions?.subscriptions.filter((s) => s.active && s.kind === 'subscription') ?? null;
  return {
    period: month,
    compared_with: n ? { from: baseline.at(-1), to: baseline[0], months: n } : null,
    ...(n ? {} : { note: 'No earlier months in the data to compare with.' }),
    floor: { paise: FLOOR_PAISE, amount: formatInr(FLOOR_PAISE), pct: FLOOR_PCT },
    total_paise: total, total: formatInr(total),
    average_total_paise: totalAvg, average_total: formatInr(totalAvg),
    total_change_paise: total - totalAvg, total_change: signed(total - totalAvg), total_change_pct: pct(total - totalAvg, totalAvg),
    observations: rowsOut.filter((c) => c.observation).map((c) => ({ ...c, text: sentence(c, month, n) })),
    rows: rowsOut.map(({ evidence_txn_ids, observation, ...c }) => ({ ...c, observation })),
    new_merchants: newMerchants,
    ...(subs ? { subscriptions: { monthly_paise: subscriptions.subscriptions_monthly_paise,
      monthly: subscriptions.subscriptions_monthly, active: subs.map((s) => s.merchant) } } : {}),
  };
}
