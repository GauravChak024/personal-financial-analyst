// Finds subscriptions from the transactions alone: the same merchant, a regular interval, similar amounts.
import { median } from './stats.js';
import { addDays, addMonths, daysBetween } from '../lib/dates.js';
import { formatInr } from '../lib/money.js';
import { byMerchant, isSpend } from './merchant.js';

const CYCLES = [
  { interval: 'weekly', min: 6, max: 8, days: 7, months: 0, perMonth: 52 / 12, minCharges: 3 },
  { interval: 'monthly', min: 26, max: 35, days: 30, months: 1, perMonth: 1, minCharges: 3 },
  { interval: 'quarterly', min: 85, max: 95, days: 91, months: 3, perMonth: 1 / 3, minCharges: 3 },
  { interval: 'yearly', min: 350, max: 380, days: 365, months: 12, perMonth: 1 / 12, minCharges: 2 },
];
const REGULAR_SHARE = 0.75;   // at least 3 in 4 gaps inside the cycle's band (one missed month is tolerated)
const SAME_PRICE = 0.10;      // amounts within 10% of each other are one price
const MAX_PRICES = 3;         // more price levels than this is not a subscription, just a merchant you use often
const ACTIVE_INTERVALS = 1.5; // active = last charge within 1.5 intervals of the data's last day
const SUBSCRIPTION_CATEGORY = 'Subscriptions';
const POSSIBLY_YEARLY_NOTE = 'One charge in the data: a year of statements cannot prove a yearly cycle.';

/** The cycle the gaps between charges fit, or null. */
function cycleOf(gaps) {
  if (!gaps.length) return null;
  const med = median(gaps);
  const cycle = CYCLES.find((c) => med >= c.min && med <= c.max);
  if (!cycle) return null;
  const regular = gaps.filter((g) => g >= cycle.min && g <= cycle.max).length;
  return regular / gaps.length >= REGULAR_SHARE ? cycle : null;
}

/** Charges split into runs at one price: a new run starts when an amount is more than 10% off the run's median. */
function priceRuns(charges) {
  const runs = [];
  for (const c of charges) {
    const run = runs.at(-1);
    const ref = run && median(run.map((x) => x.paise));
    if (run && Math.abs(c.paise - ref) / ref <= SAME_PRICE) run.push(c);
    else runs.push([c]);
  }
  return runs;
}

/** Similar amounts: few price levels, and every level but the newest seen at least twice. */
const similarAmounts = (runs) => runs.length <= MAX_PRICES && runs.slice(0, -1).every((r) => r.length >= 2);

/** The latest lasting price rise between two runs of ≥ 2 charges, or null. */
function priceRise(runs) {
  let rise = null;
  for (let i = 1; i < runs.length; i++) {
    const before = runs[i - 1], after = runs[i];
    if (before.length < 2 || after.length < 2) continue;
    const from = median(before.map((c) => c.paise)), to = median(after.map((c) => c.paise));
    if (to > from) {
      rise = { from_paise: Math.round(from), from: formatInr(Math.round(from)), to_paise: Math.round(to),
        to: formatInr(Math.round(to)), month: after[0].date.slice(0, 7), date: after[0].date };
    }
  }
  return rise;
}

const nextDate = (d, cycle) => (cycle.months ? addMonths(d, cycle.months) : addDays(d, cycle.days));

function describe(group, charges, cycle, runs, asOf) {
  const last = charges.at(-1);
  const current = runs.at(-1).length >= 2 || runs.length === 1 ? runs.at(-1) : runs.at(-2);
  const typical = Math.round(median(current.map((c) => c.paise)));
  const monthly = Math.round(typical * cycle.perMonth);
  const category = last.category;
  return {
    merchant: group.label,
    kind: category === SUBSCRIPTION_CATEGORY ? 'subscription' : 'recurring',
    category,
    interval: cycle.interval,
    typical_paise: typical, typical: formatInr(typical),
    monthly_paise: monthly, monthly: formatInr(monthly),
    charges: charges.length,
    first_date: charges[0].date,
    last_date: last.date,
    last_paise: last.paise, last: formatInr(last.paise),
    next_expected: nextDate(last.date, cycle),
    active: daysBetween(last.date, asOf) <= ACTIVE_INTERVALS * cycle.days,
    price_rise: priceRise(runs),
    evidence_txn_ids: charges.map((c) => c.id),
  };
}

function possiblyYearly(group, charge, asOf) {
  const monthly = Math.round(charge.paise / 12);
  return {
    merchant: group.label, kind: 'subscription', category: charge.category, interval: 'possibly yearly',
    typical_paise: charge.paise, typical: formatInr(charge.paise), monthly_paise: monthly, monthly: formatInr(monthly),
    charges: 1, first_date: charge.date, last_date: charge.date, last_paise: charge.paise, last: formatInr(charge.paise),
    next_expected: addMonths(charge.date, 12), active: daysBetween(charge.date, asOf) <= 365,
    price_rise: null, note: POSSIBLY_YEARLY_NOTE, evidence_txn_ids: [charge.id],
  };
}

/** asOf: the day "still active" is judged on, by default the last day of the data. */
export function detectSubscriptions(rows, { asOf = null } = {}) {
  const day = asOf ?? rows.reduce((m, r) => (r.date > m ? r.date : m), '');
  const found = [], maybe = [];
  for (const group of byMerchant(rows.filter(isSpend)).values()) {
    const charges = group.rows.map((r) => ({ id: r.id, date: r.date, paise: -r.amount_paise, category: r.category }));
    const gaps = charges.slice(1).map((c, i) => daysBetween(charges[i].date, c.date));
    const cycle = cycleOf(gaps);
    const runs = priceRuns(charges);
    if (cycle && charges.length >= cycle.minCharges && similarAmounts(runs)) {
      found.push(describe(group, charges, cycle, runs, day));
    } else if (charges.length === 1 && charges[0].category === SUBSCRIPTION_CATEGORY) {
      maybe.push(possiblyYearly(group, charges[0], day));
    }
  }
  found.sort((a, b) => b.monthly_paise - a.monthly_paise || a.merchant.localeCompare(b.merchant));
  const total = (kind) => found.filter((s) => s.active && s.kind === kind).reduce((sum, s) => sum + s.monthly_paise, 0);
  const subs = total('subscription'), recurring = total('recurring');
  return {
    as_of: day,
    subscriptions: found,
    possibly_yearly: maybe,
    subscriptions_monthly_paise: subs, subscriptions_monthly: formatInr(subs),
    recurring_monthly_paise: recurring, recurring_monthly: formatInr(recurring),
  };
}
