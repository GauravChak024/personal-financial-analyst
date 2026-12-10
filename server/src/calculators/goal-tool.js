// goal_calc: the SIP a target needs, or how long it takes. The only calculator that reads the user's data.
import { loadInsightRows } from '../insights/rows.js';
import { formatInr } from '../lib/money.js';
import { monthsToReach, project, sipNeeded } from './growth.js';
import { futureCost } from './inflation.js';
import { atRates, duration, inr, need, NOT_A_PROMISE, pct, termOf, yearly } from './present.js';
import { averageSavings } from './savings.js';

const RATES = { growth: [8, 10, 12], saving: [0, 8, 12] };

function ownSavings(db) {
  const s = averageSavings(loadInsightRows(db));
  need(s, 'there is no full month of transactions to work out your average savings: say how much you can save a month');
  need(s.average_paise > 0, `on average more went out than came in from ${s.from} to ${s.to} (${formatInr(s.average_paise)} a month), so there are no savings to project: say how much you can save a month`);
  return { monthly: Math.round(s.average_paise / 100), basis: `your own average over ${s.months} full month${s.months === 1 ? '' : 's'} (${s.from} to ${s.to}): money in minus spending, with investments counted as saved` };
}

export function goal(a, db) {
  const months = termOf(a);
  const plan = { target: a.target, lumpSum: a.already_saved, stepUpPct: a.step_up_pct };
  const head = { target: inr(a.target), ...(a.already_saved ? { already_saved: inr(a.already_saved) } : {}),
    ...(a.step_up_pct ? { step_up: `${pct(a.step_up_pct)} a year` } : {}) };
  const tail = [...(a.inflation_pct !== undefined ? [`The target is in today's prices and rises ${pct(a.inflation_pct)} a year.`] : []), NOT_A_PROMISE];
  if (months) {
    const target = a.inflation_pct === undefined ? a.target : futureCost(a.target, a.inflation_pct, months / 12);
    return { ...head, period: duration(months), ...(a.inflation_pct !== undefined ? { target_after_inflation: inr(target) } : {}),
      ...atRates(a.annual_return_pct, RATES.growth, 'annual_return', (ratePct, withRows) => {
        const sipRupees = Math.ceil(sipNeeded({ ...plan, target, months, ratePct }) - 1e-6);
        const p = project({ monthly: sipRupees, lumpSum: a.already_saved, ratePct, months, stepUpPct: a.step_up_pct });
        return { monthly_sip_needed: inr(sipRupees), invested: inr(p.invested), gain: inr(p.gains),
          ...(a.monthly ? { your_monthly_saving: inr(a.monthly), it_grows_to: inr(project({ monthly: a.monthly, lumpSum: a.already_saved, ratePct, months, stepUpPct: a.step_up_pct }).value) } : {}),
          ...(withRows ? yearly(p.rows.map((r) => ({ year: r.year, invested: inr(r.invested), value: inr(r.value) }))) : {}) };
      }), assumptions: tail };
  }
  const own = a.monthly ? { monthly: a.monthly, basis: 'the amount in the question' } : ownSavings(db);
  return { ...head, monthly_saving: inr(own.monthly), monthly_saving_is: own.basis,
    ...atRates(a.annual_return_pct, RATES.saving, 'annual_return', (ratePct) => {
      const n = monthsToReach({ ...plan, monthly: own.monthly, ratePct, inflationPct: a.inflation_pct });
      return { time_needed: n === null ? 'not within 100 years at this pace' : duration(n), ...(n !== null ? { months: n } : {}) };
    }), assumptions: [...(a.annual_return_pct === undefined ? ['0% = kept as cash with no return.'] : []), ...tail] };
}
