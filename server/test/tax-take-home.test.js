// Take-home pay in the tax calculator.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openDb } from '../src/db/index.js';
import { ROOT } from '../src/config.js';
import { createRulesService } from '../src/tax/rules.js';
import { createTaxToolHandlers } from '../src/tax/tools.js';
import { solveGross, takeHomeAt, PAYROLL_DEFAULTS } from '../src/tax/take-home.js';

const rules = createRulesService({ db: openDb(':memory:'), rulesDir: join(ROOT, 'rules') });
rules.approve('2026-27');
const { pack } = rules.get('2026-27');
const tools = createTaxToolHandlers({ rules, tax: null, investments: null, now: () => Date.parse('2026-12-14T12:00:00+05:30') });

test('forward: ₹29L gross → tax ₹4,44,600 and about ₹2,02,617 a month in hand (minimum PF, ₹200 professional tax)', () => {
  const { take_home: t } = takeHomeAt(pack, {}, 'new', 2900000, PAYROLL_DEFAULTS);
  assert.deepEqual({ ...t }, { gross_salary: 2900000, income_tax: 444600, employee_pf: 21600, professional_tax: 2400,
    in_hand_annual: 2431400, in_hand_monthly: 202616.67 });
});

test('reverse: ₹2,00,000 a month in hand needs ₹28,54,4xx gross in the new regime; the answer is the lowest such gross', () => {
  const g = solveGross(pack, {}, 'new', 200000, PAYROLL_DEFAULTS);
  assert.ok(g > 2854000 && g < 2855000, `gross ${g}`);
  assert.ok(takeHomeAt(pack, {}, 'new', g, PAYROLL_DEFAULTS).take_home.in_hand_monthly >= 200000);
  assert.ok(takeHomeAt(pack, {}, 'new', g - 1, PAYROLL_DEFAULTS).take_home.in_hand_monthly < 200000);
});

test('the tax_calc tool: reverse mode for both regimes with stated assumptions; a full-basic PF needs more gross', () => {
  const out = tools.tax_calc({ target_take_home_monthly: 200000, regime: 'both' });
  assert.equal(out.tax_year, '2026-27');
  assert.equal(out.target_take_home_monthly, '₹2,00,000.00');
  assert.deepEqual(out.regimes.map((r) => r.regime), ['new', 'old']);
  const [n, o] = out.regimes;
  assert.match(n.gross_salary_needed, /^₹28,54,\d{3}\.00$/);
  assert.ok(Number(o.gross_salary_needed.replace(/[₹,]/g, '')) > Number(n.gross_salary_needed.replace(/[₹,]/g, '')), 'old regime with no deductions needs more');
  assert.ok(out.assumptions.some((a) => /CTC/.test(a)) && out.assumptions.some((a) => /1,800/.test(a)));
  const fullBasic = tools.tax_calc({ target_take_home_monthly: 200000, regime: 'new', payroll: { employee_pf_monthly: 14500 } });
  assert.ok(Number(fullBasic.regimes[0].gross_salary_needed.replace(/[₹,]/g, '')) > 3000000);
  assert.ok(!fullBasic.assumptions.some((a) => /PF assumed/.test(a)), 'a given PF is not an assumption');
  const fwd = tools.tax_calc({ salary: { gross: 2900000 }, regime: 'new', payroll: {} });
  assert.equal(fwd.regimes[0].take_home.in_hand_monthly, '₹2,02,616.67');
  assert.equal(fwd.regimes[0].tax.total_tax, '₹4,44,600.00');
  assert.throws(() => tools.tax_calc({ salary: { gross: 1 }, target_take_home_monthly: 5 }), /either salary.gross or target/);
  const plain = tools.tax_calc({ salary: { gross: 2900000 }, regime: 'new' });
  assert.equal(plain.result.total_tax, '₹4,44,600.00', 'plain tax_calc keeps its shape');
  assert.equal(plain.result.take_home.in_hand_monthly, '₹2,02,616.67', 'and always carries take-home pay for a salary');
  assert.ok(plain.take_home_assumptions.length >= 3);
  assert.equal(tools.tax_calc({ other_income: { deposit_interest: 50000 }, regime: 'new' }).result.take_home, undefined, 'no salary: no take-home');
});
