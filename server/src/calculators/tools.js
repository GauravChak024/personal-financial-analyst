// The calculators as chat tools. A missing rate is never made up: the result compares a few examples instead.
import { addMonths, daysBetween, todayIst } from '../lib/dates.js';
import { effectiveRatePct, fixedDeposit, recurringDeposit } from './deposits.js';
import { goal } from './goal-tool.js';
import { project } from './growth.js';
import { futureCost, realReturnPct, todaysWorth } from './inflation.js';
import { loan } from './loan-tool.js';
import { atRates, duration, inr, need, NOT_A_PROMISE, pct, termOf, yearly } from './present.js';
import { cagrPct, xirrPct } from './returns.js';

const DEFAULT_INFLATION_PCT = 6;
const RATES = { growth: [8, 10, 12], deposit: [6, 7, 8] };

function sip(a) {
  need(a.monthly || a.lump_sum, 'give monthly (a SIP) or lump_sum (a one-time investment)');
  const months = termOf(a);
  need(months, 'give the period: years and/or months');
  const plan = { monthly: a.monthly, lumpSum: a.lump_sum, months, stepUpPct: a.step_up_pct };
  return {
    ...(a.monthly ? { monthly_sip: inr(a.monthly) } : {}), ...(a.lump_sum ? { lump_sum: inr(a.lump_sum) } : {}),
    ...(a.step_up_pct ? { step_up: `${pct(a.step_up_pct)} a year` } : {}), period: duration(months),
    ...atRates(a.annual_return_pct, RATES.growth, 'annual_return', (ratePct, withRows) => {
      const p = project({ ...plan, ratePct });
      return { invested: inr(p.invested), final_value: inr(p.value), gain: inr(p.gains),
        ...(a.inflation_pct !== undefined ? { final_value_in_todays_money: inr(todaysWorth(p.value, a.inflation_pct, months / 12)) } : {}),
        ...(withRows ? yearly(p.rows.map((r) => ({ year: r.year, invested: inr(r.invested), value: inr(r.value) }))) : {}) };
    }),
    assumptions: [...(a.monthly ? ['The SIP is paid at the start of each month and grows monthly at the yearly rate ÷ 12.'] : []),
      ...(a.lump_sum ? ['The lump sum compounds once a year.'] : []), NOT_A_PROMISE],
  };
}

function deposit(a) {
  need((a.principal === undefined) !== (a.monthly === undefined), 'give principal (fixed deposit) or monthly (recurring deposit), not both');
  const months = termOf(a);
  need(months, 'give the period: years and/or months');
  return {
    type: a.principal ? 'fixed deposit' : 'recurring deposit', deposit: inr(a.principal ?? a.monthly), period: duration(months), compounding: a.compounding,
    ...atRates(a.annual_rate_pct, RATES.deposit, 'annual_rate', (ratePct) => {
      const d = a.principal ? fixedDeposit({ principal: a.principal, ratePct, years: months / 12, compounding: a.compounding })
        : recurringDeposit({ monthly: a.monthly, ratePct, months, compounding: a.compounding });
      return { invested: inr(d.invested), maturity_amount: inr(d.maturity), interest: inr(d.interest),
        effective_annual_rate: pct(effectiveRatePct(ratePct, a.compounding)) };
    }),
    assumptions: ['The rate stays the same for the whole period.', 'Interest is before tax (it is taxed as income, and the bank may deduct TDS).'],
  };
}

function inflation(a) {
  const rate = a.inflation_pct ?? DEFAULT_INFLATION_PCT;
  const months = termOf(a);
  need(a.amount || a.nominal_return_pct !== undefined, 'give an amount (with years), or nominal_return_pct');
  need(!a.amount || months, 'give the period: years and/or months');
  const years = months / 12;
  return {
    inflation: `${pct(rate)} a year`,
    ...(a.amount ? { amount: inr(a.amount), period: duration(months), future_cost: inr(futureCost(a.amount, rate, years)),
      future_cost_means: `what costs ${inr(a.amount)} today will cost this after ${duration(months)}`,
      worth_in_todays_money: inr(todaysWorth(a.amount, rate, years)),
      worth_means: `what ${inr(a.amount)} kept as cash for ${duration(months)} will buy, in today's prices`,
      value_lost: inr(a.amount - todaysWorth(a.amount, rate, years)) } : {}),
    ...(a.nominal_return_pct !== undefined ? { nominal_return: pct(a.nominal_return_pct), real_return: pct(realReturnPct(a.nominal_return_pct, rate)) } : {}),
    assumptions: [a.inflation_pct === undefined ? `Inflation assumed at ${DEFAULT_INFLATION_PCT}% a year; your own costs (rent, school fees) may rise faster.` : 'Inflation stays the same every year.'],
  };
}

function returns(a, today) {
  const to = a.to ?? today;
  const out = (kind, ratePct, put, got, extra = {}) => ({ method: kind, annual_return: pct(ratePct), invested: inr(put), value: inr(got),
    [got >= put ? 'gain' : 'loss']: inr(Math.abs(got - put)), absolute_return: pct(((got - put) / put) * 100), ...extra });
  const xirr = (flows, put, got, extra) => {
    const r = xirrPct(flows);
    need(r !== null, 'no yearly rate fits these cash flows: check the dates and amounts');
    return out('XIRR (yearly rate over dated cash flows)', r, put, got, extra);
  };

  if (a.invested) {
    const received = [...(a.received ?? []), ...(a.current_value ? [{ date: to, amount: a.current_value }] : [])];
    need(received.length, 'give what came back: received and/or current_value');
    const flows = [...a.invested.map((f) => ({ date: f.date, amount: -f.amount })), ...received];
    need(flows.every((f) => !Number.isNaN(Date.parse(f.date))), 'a date in the cash flows is not a real date');
    const sum = (list) => list.reduce((s, f) => s + f.amount, 0);
    return xirr(flows, sum(a.invested), sum(received), { cash_flows: flows.length });
  }
  need(a.current_value, 'give current_value (what it is worth now, or was sold for)');
  if (a.monthly_investment) {
    need(a.months || a.years, 'give months: how many instalments were paid');
    const n = a.months ?? Math.round(a.years * 12);
    const flows = Array.from({ length: n }, (_, m) => ({ date: addMonths(to, m - n), amount: -a.monthly_investment }));
    return xirr([...flows, { date: to, amount: a.current_value }], a.monthly_investment * n, a.current_value,
      { instalments: n, assumption: `one instalment a month, the last one a month before ${to}` });
  }
  need(a.invested_amount, 'give invested_amount, monthly_investment, or the invested list');
  const years = a.years ?? (a.from ? daysBetween(a.from, to) / 365.25 : null);
  need(years > 0, 'give how long it was held: years, or from (a date before the end date)');
  return out('CAGR (yearly compound growth)', cagrPct(a.invested_amount, a.current_value, years), a.invested_amount, a.current_value,
    { held: `${Math.round(years * 100) / 100} years`, ...(years < 1 ? { note: 'Held for under a year: the yearly rate extrapolates a short period; the absolute return is the fairer figure.' } : {}) });
}

/** db is only for goal_calc, which can use the user's average savings. */
export function createCalculatorHandlers({ db, now = () => Date.now() }) {
  return { sip_calc: sip, goal_calc: (a) => goal(a, db), returns_calc: (a) => returns(a, todayIst(now())),
    deposit_calc: deposit, inflation_calc: inflation, loan_calc: loan };
}
