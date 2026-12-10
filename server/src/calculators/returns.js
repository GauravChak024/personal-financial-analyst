// Yearly returns: CAGR for one amount in and one out, XIRR for dated cash flows.
import { daysBetween } from '../lib/dates.js';

export const cagrPct = (start, end, years) => ((end / start) ** (1 / years) - 1) * 100;

const LOW = -0.9999, HIGH = 1000;   // −99.99% to +100,000% a year

/**
 * flows: [{ date, amount }], negative = put in, positive = received. null when no rate fits.
 * Solved by bisection: slower than Newton's method, but it can't diverge.
 */
export function xirrPct(flows) {
  const first = flows.reduce((m, f) => (f.date < m ? f.date : m), flows[0].date);
  const timed = flows.map((f) => ({ amount: f.amount, t: daysBetween(first, f.date) / 365 }));
  const npv = (r) => timed.reduce((s, f) => s + f.amount / (1 + r) ** f.t, 0);
  let lo = LOW, hi = HIGH;
  if (npv(lo) * npv(hi) > 0) return null;
  const rising = npv(hi) > npv(lo);
  for (let n = 0; n < 200 && hi - lo > 1e-12; n += 1) {
    const mid = (lo + hi) / 2;
    if (npv(mid) > 0 === rising) hi = mid; else lo = mid;
  }
  return ((lo + hi) / 2) * 100;
}
