// Golden tests for the calculators.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { effectiveRatePct, fixedDeposit, recurringDeposit } from '../src/calculators/deposits.js';
import { monthsToReach, project, sipNeeded } from '../src/calculators/growth.js';
import { futureCost, realReturnPct, todaysWorth } from '../src/calculators/inflation.js';
import { balanceAfter, changeLoan, emiFor, payDown, prepayOrInvest, principalFor } from '../src/calculators/loans.js';
import { cagrPct, xirrPct } from '../src/calculators/returns.js';
import { averageSavings } from '../src/calculators/savings.js';
import { duration, inr } from '../src/calculators/present.js';
import { createCalculatorHandlers } from '../src/calculators/tools.js';
import { schemaOf } from '../src/chat/tools/schemas.js';

const near = (got, want, tol = 0.5) => assert.ok(Math.abs(got - want) <= tol, `${got} is not within ${tol} of ${want}`);

test('SIP: ₹10,000 a month at 12% for 10 years = ₹23,23,391; the closed form agrees; lump sum compounds yearly', () => {
  const p = project({ monthly: 10000, ratePct: 12, months: 120 });
  near(p.value, 2323391);
  near(p.value, 10000 * ((1.01 ** 120 - 1) / 0.01) * 1.01, 1e-3);
  assert.equal(p.invested, 1200000);
  assert.equal(p.rows.length, 10);
  near(project({ lumpSum: 100000, ratePct: 12, months: 120 }).value, 310585);
  assert.equal(project({ monthly: 5000, ratePct: 0, months: 30 }).value, 150000, '0% is just the money put in');
});

test('step-up SIP: each year\'s instalments are a plain SIP grown to the end (sum of closed forms)', () => {
  let want = 0;
  for (let y = 0; y < 10; y += 1) want += 10000 * 1.1 ** y * ((1.01 ** 12 - 1) / 0.01) * 1.01 * 1.01 ** (12 * (9 - y));
  near(project({ monthly: 10000, ratePct: 12, months: 120, stepUpPct: 10 }).value, want, 1e-2);
});

test('goal: the SIP found grows to the target, one rupee less does not; time to a goal matches counting', () => {
  const sip = sipNeeded({ target: 1e7, months: 180, ratePct: 12 });
  near(sip, 19819, 1);
  near(project({ monthly: sip, ratePct: 12, months: 180 }).value, 1e7, 1e-2);
  assert.equal(sipNeeded({ target: 100000, months: 120, ratePct: 12, lumpSum: 100000 }), 0, 'what is saved already gets there');
  assert.equal(monthsToReach({ target: 1000000, monthly: 20000, ratePct: 0 }), 50);
  assert.equal(monthsToReach({ target: 1000000, monthly: 20000, ratePct: 0, lumpSum: 1000000 }), 0);
  const n = monthsToReach({ target: 1000000, monthly: 20000, ratePct: 12 });
  assert.ok(project({ monthly: 20000, ratePct: 12, months: n }).value >= 1e6 && project({ monthly: 20000, ratePct: 12, months: n - 1 }).value < 1e6);
  assert.equal(monthsToReach({ target: 1e9, monthly: 100, ratePct: 0, inflationPct: 6 }), null, 'never');
});

test('deposits: FD ₹1,00,000 at 7% quarterly for 5 years = ₹1,41,478; RD ₹5,000 = ₹3,59,664; 7% pays 7.19%', () => {
  near(fixedDeposit({ principal: 100000, ratePct: 7, years: 5 }).maturity, 141478);
  near(fixedDeposit({ principal: 100000, ratePct: 7, years: 5, compounding: 'simple' }).maturity, 135000, 1e-6);
  const rd = recurringDeposit({ monthly: 5000, ratePct: 7, months: 60 });
  const i = 7 / 400;   // the banks' RD formula: R × ((1+i)^n − 1) / (1 − (1+i)^(−1/3)), n quarters
  near(rd.maturity, (5000 * ((1 + i) ** 20 - 1)) / (1 - (1 + i) ** (-1 / 3)), 1e-3);
  near(rd.maturity, 359664);
  near(effectiveRatePct(7, 'quarterly'), 7.1859, 1e-4);
});

test('returns: CAGR doubling in 5 years = 14.87%; XIRR matches the spreadsheet documentation example (37.34%)', () => {
  near(cagrPct(100000, 200000, 5), 14.8698, 1e-4);
  near(xirrPct([{ date: '2008-01-01', amount: -10000 }, { date: '2008-03-01', amount: 2750 }, { date: '2008-10-30', amount: 4250 },
    { date: '2009-02-15', amount: 3250 }, { date: '2009-04-01', amount: 2750 }]), 37.33625, 1e-4);
  near(xirrPct([{ date: '2025-01-01', amount: -100 }, { date: '2026-01-01', amount: 80 }]), -20, 1e-6);
  assert.equal(xirrPct([{ date: '2025-01-01', amount: -100 }, { date: '2026-01-01', amount: -5 }]), null, 'money only goes in');
});

test('inflation: future cost, purchasing power and real return are exact inverses', () => {
  near(futureCost(100000, 6, 10), 179085);
  near(todaysWorth(futureCost(100000, 6, 10), 6, 10), 100000, 1e-6);
  near(realReturnPct(7, 6), 0.9434, 1e-4);
});

test('loans: ₹50L at 8.5% for 20 years = EMI ₹43,391, interest ₹54,13,879; EMI, tenure and amount invert each other', () => {
  const emi = emiFor(5000000, 8.5, 240);
  near(emi, 43391.16, 0.01);
  const run = payDown({ principal: 5000000, ratePct: 8.5, emi });
  assert.equal(run.months, 240);
  near(run.interest, 5413879, 1);
  near(run.rows.reduce((s, r) => s + r.principal_paid, 0), 5000000, 0.01);
  near(principalFor(emi, 8.5, 240), 5000000, 1e-3);
  assert.equal(emiFor(120000, 0, 12), 10000);
  assert.equal(payDown({ principal: 5000000, ratePct: 8.5, emi: 35000 }), null, 'below the first month\'s interest: never ends');
  const closed = 5000000 * (1 + 8.5 / 1200) ** 36 - emi * (((1 + 8.5 / 1200) ** 36 - 1) / (8.5 / 1200));
  near(balanceAfter(5000000, 8.5, emi, 36).balance, closed, 1e-2);
});

test('prepaying: keeping the EMI saves more interest than keeping the tenure; a full repayment ends the loan', () => {
  const emi = emiFor(5000000, 8.5, 240);
  const c = changeLoan({ principal: 5000000, ratePct: 8.5, emi, months: 240, afterMonths: 36, lump: 500000 });
  near(c.balanceBefore - c.balance, 500000, 1e-6);
  assert.ok(c.keepEmi.months < 240 && c.keepEmi.interest < c.keepTenure.interest);
  near(c.keepTenure.emi, emiFor(c.balance, 8.5, 204), 1e-9);
  assert.equal(changeLoan({ principal: 100000, ratePct: 10, emi: emiFor(100000, 10, 24), months: 24, lump: 100000 }).keepEmi.months, 0);
  assert.equal(changeLoan({ principal: 5000000, ratePct: 8, emi: emiFor(5000000, 8, 240), months: 240, newRatePct: 12 }).keepEmi, null);
  const up = changeLoan({ principal: 5000000, ratePct: 8, emi: emiFor(5000000, 8, 240), months: 240, newRatePct: 8.5 });
  near(up.keepTenure.emi, 43391.16, 0.01);
  assert.ok(up.keepEmi.months > 240);
});

test('prepay or invest: even when the return equals the loan rate, investing ahead above it, prepaying below it', () => {
  const emi = emiFor(5000000, 8.5, 240), run = payDown({ principal: 4500000, ratePct: 8.5, emi });
  const at = (returnPct) => prepayOrInvest({ emi, lump: 500000, monthsLeft: 240, monthsSaved: 240 - run.months, returnPct });
  const same = at(((1 + 8.5 / 1200) ** 12 - 1) * 100);   // the loan's own effective rate
  assert.ok(Math.abs(same.prepay / same.invest - 1) < 0.02, `${same.prepay} vs ${same.invest}`);   // the last part-month aside
  assert.ok(at(12).invest > at(12).prepay && at(6).invest < at(6).prepay);
  near(at(12).invest, 500000 * 1.12 ** 20, 1e-3);
});

const row = (date, rupees, kind = 'expense', is_transfer = false) => ({ id: 1, date, amount_paise: rupees * 100, category_kind: kind, is_transfer });

test('own savings: full months only, transfers left out, investments count as saved', () => {
  const rows = [row('2025-12-01', 100000, 'income'), row('2025-12-31', -60000), row('2026-01-01', 100000, 'income'), row('2026-01-10', -50000),
    row('2026-01-11', -20000, 'investment'), row('2026-01-12', -30000, 'transfer', true), row('2026-02-01', 100000, 'income'), row('2026-02-10', -5000)];
  assert.deepEqual(averageSavings(rows), { average_paise: 45000_00, from: '2025-12', to: '2026-01', months: 2 }, 'February is not over');
  assert.equal(averageSavings([]), null);
  assert.equal(averageSavings([row('2026-01-20', 5), row('2026-02-10', 5)]), null);
});

// ── the tools ────────────────────────────────────────────────────────────────
const db = { prepare: () => ({ all: () => [row('2026-01-01', 100000, 'income'), row('2026-01-31', -60000)] }) };
const tools = createCalculatorHandlers({ db, now: () => Date.parse('2026-12-15T12:00:00+05:30') });
const call = (name, args) => tools[name](schemaOf(name).parse(args));   // the same validation as a real call

test('tools show whole rupees; a missing rate gives examples side by side, never one invented rate', () => {
  assert.equal(inr(2323390.76), '₹23,23,391');
  assert.equal(duration(188), '15 years 8 months');
  assert.equal(duration(1), '1 month');
  const s = call('sip_calc', { monthly: 10000, years: 10, annual_return_pct: 12 });
  assert.deepEqual([s.final_value, s.invested, s.rows.length], ['₹23,23,391', '₹12,00,000', 10]);
  const open = call('sip_calc', { monthly: 10000, years: 10 });
  assert.deepEqual(open.rows.map((r) => r.annual_return), ['8%', '10%', '12%']);
  assert.match(open.rate_note, /examples, not forecasts/);
  assert.match(call('inflation_calc', { amount: 100000, years: 10 }).assumptions[0], /assumed at 6%/);
  assert.equal(call('deposit_calc', { principal: 100000, years: 5, annual_rate_pct: 7 }).maturity_amount, '₹1,41,478');
});

test('loan_calc finds whichever of amount, tenure and EMI is missing, and both ways to use a prepayment', () => {
  assert.equal(call('loan_calc', { principal: 5000000, years: 20, annual_rate_pct: 8.5 }).emi, '₹43,391');
  assert.equal(call('loan_calc', { principal: 3000000, emi: 30000, annual_rate_pct: 8.5 }).tenure, '14 years 7 months');
  assert.equal(call('loan_calc', { emi: 43391.16, years: 20, annual_rate_pct: 8.5 }).loan_amount, '₹50,00,000');
  const c = call('loan_calc', { principal: 5000000, years: 20, annual_rate_pct: 8.5, part_payment: 500000, after_months: 36 }).after_the_change;
  assert.ok(c.keep_the_emi.finishes_sooner_by && c.keep_the_tenure.emi_lower_by);
  assert.match(call('loan_calc', { principal: 5000000, years: 20, annual_rate_pct: 8.5, extra_yearly: 50000 }).with_extra_payments.interest_saved, /^₹/);
  const choice = call('loan_calc', { principal: 5000000, years: 20, annual_rate_pct: 8.5, part_payment: 500000, invest_instead_pct: 12 }).prepay_or_invest;
  assert.equal(choice.larger, 'investing');
  assert.match(choice.if_invested, /₹5,00,000 grows to ₹48,23,147/);
  assert.equal(call('loan_calc', { principal: 5000000, years: 20, annual_rate_pct: 8.5, part_payment: 500000, invest_instead_pct: 6 }).prepay_or_invest.larger, 'prepaying');
  assert.throws(() => call('loan_calc', { principal: 5000000, years: 20, invest_instead_pct: 12 }), /needs part_payment/);
  const same = call('loan_calc', { principal: 5000000, years: 20, emi: 43391, annual_rate_pct: 8.5 });
  assert.equal(same.note, undefined, 'a rounded EMI agrees with the tenure');
  const clash = call('loan_calc', { principal: 5000000, years: 20, emi: 50000, annual_rate_pct: 8.5 });
  assert.match(clash.note, /₹43,391, not ₹50,000/);
  assert.throws(() => call('loan_calc', { principal: 5000000, emi: 30000, annual_rate_pct: 8.5 }), /does not cover the interest/);
  assert.throws(() => call('loan_calc', { principal: 5000000 }), /give two of/);
});

test('returns_calc: CAGR, a regular SIP and dated flows; goal_calc uses the user\'s own savings when none are given', () => {
  assert.equal(call('returns_calc', { invested_amount: 100000, current_value: 200000, years: 5 }).annual_return, '14.87%');
  const sip = call('returns_calc', { monthly_investment: 10000, months: 60, current_value: 800000 });
  assert.equal(sip.invested, '₹6,00,000');
  assert.ok(parseFloat(sip.annual_return) > 11 && parseFloat(sip.annual_return) < 12);
  assert.equal(call('returns_calc', { invested: [{ date: '2025-12-15', amount: 100000 }], current_value: 110000 }).annual_return, '10%');
  assert.match(call('returns_calc', { invested_amount: 100, current_value: 90, years: 0.5 }).note, /under a year/);
  const g = call('goal_calc', { target: 1000000 });
  assert.equal(g.monthly_saving, '₹40,000');
  assert.deepEqual([g.rows[0].annual_return, g.rows[0].time_needed], ['0%', '2 years 1 month']);
  assert.match(g.monthly_saving_is, /your own average over 1 full month/);
  assert.equal(call('goal_calc', { target: 10000000, years: 15, annual_return_pct: 12 }).monthly_sip_needed, '₹19,819');
  assert.equal(call('goal_calc', { target: 100000, years: 10, inflation_pct: 6, annual_return_pct: 12 }).target_after_inflation, '₹1,79,085');
  assert.throws(() => call('sip_calc', { monthly: 5000 }), /give the period/);
  assert.throws(() => call('sip_calc', { lump_sum: 1e11, years: 60, annual_return_pct: 60 }), /too large/);
});
