// Dates as YYYY-MM-DD text and months as YYYY-MM. Arithmetic is in UTC, so no time zone can shift a day.
import { ValidationError } from './errors.js';

const DAY_MS = 86_400_000;
const pad = (n) => String(n).padStart(2, '0');
const toDate = (d) => new Date(`${d}T00:00:00Z`);
const fromDate = (dt) => dt.toISOString().slice(0, 10);

/** Today in India (UTC+5:30). */
export const todayIst = (now = Date.now()) => new Date(now + 330 * 60_000).toISOString().slice(0, 10);

/** A real calendar day, so 2025-02-31 is refused. */
export const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s)) && !Number.isNaN(Date.parse(s)) && fromDate(toDate(s)) === s;

export const daysBetween = (a, b) => Math.round((toDate(b) - toDate(a)) / DAY_MS);
export const addDays = (d, n) => fromDate(new Date(toDate(d).getTime() + n * DAY_MS));

// ── months ──
export const monthOf = (d) => d.slice(0, 7);

/** shiftMonth('2026-01', -2) → '2025-11' */
export function shiftMonth(month, n) {
  const [y, m] = month.split('-').map(Number);
  const i = y * 12 + (m - 1) + n;
  return `${Math.floor(i / 12)}-${pad((i % 12) + 1)}`;
}

export function lastDayOf(month) {
  const [y, m] = month.split('-').map(Number);
  return `${month}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;
}

/** Same day n months later, or the month's last day: addMonths('2026-01-31') → '2026-02-28' */
export function addMonths(d, n) {
  const last = lastDayOf(shiftMonth(monthOf(d), n));
  return `${monthOf(last)}-${pad(Math.min(Number(d.slice(8)), Number(last.slice(8))))}`;
}

// ── the Indian tax year, April to March, written 2025-26 ──
const yearLabel = (start) => `${start}-${pad((start + 1) % 100)}`;

/** The tax year a day falls in: '2024-07-23' → '2024-25' */
export function taxYearOf(d) {
  const [y, m] = d.split('-').map(Number);
  return yearLabel(m >= 4 ? y : y - 1);
}

export function taxYearPeriod(label) {
  const start = Number(label.slice(0, 4));
  return { from: `${start}-04-01`, to: `${start + 1}-03-31` };
}

export const shiftTaxYear = (label, n) => yearLabel(Number(label.slice(0, 4)) + n);

/** Check a tax year from outside. */
export function checkTaxYear(value, field = 'year') {
  const s = String(value ?? '');
  if (!/^\d{4}-\d{2}$/.test(s) || yearLabel(Number(s.slice(0, 4))) !== s) throw new ValidationError(`${field}: a tax year like 2025-26`);
  return s;
}
