// Writes the test-only rules packs in this folder (run: node make-fixtures.mjs). They follow the contract's schema
// with well-known values for 2024-25 and 2025-26 so the engines can be tested before (and independently of) the real
// packs in rules/. Not a source of truth for any tax figure: the real packs are.
import { writeFileSync } from 'node:fs';

const src = 'fx';
const sources = { fx: { title: 'Test fixture (values as in the Finance Acts; not for real use)', url: 'https://incometax.gov.in/', verified_on: '2026-12-12' } };
const surchargeNew = [{ above: 5000000, rate_pct: 10 }, { above: 10000000, rate_pct: 15 }, { above: 20000000, rate_pct: 25 }];
const oldRegime = {
  section: null, default: false,
  slabs_by_age: {
    below_60: [{ upto: 250000, rate_pct: 0 }, { upto: 500000, rate_pct: 5 }, { upto: 1000000, rate_pct: 20 }, { upto: null, rate_pct: 30 }],
    '60_to_80': [{ upto: 300000, rate_pct: 0 }, { upto: 500000, rate_pct: 5 }, { upto: 1000000, rate_pct: 20 }, { upto: null, rate_pct: 30 }],
    '80_plus': [{ upto: 500000, rate_pct: 0 }, { upto: 1000000, rate_pct: 20 }, { upto: null, rate_pct: 30 }],
  },
  standard_deduction_salary: 50000, professional_tax_allowed: true, exempt_allowances_allowed: true,
  rebate: { section: '87A', max_total_income: 500000, max_rebate: 12500, marginal_relief: false, not_against: ['ltcg_112a'], source: src },
  surcharge: [...surchargeNew, { above: 50000000, rate_pct: 37 }], surcharge_cap_pct_special: 15, surcharge_marginal_relief: true,
  surcharge_special_incomes: ['stcg_111a', 'ltcg_112a', 'ltcg_other', 'dividends'],
  deductions: {
    '80C': { limit: 150000 }, '80CCD(1B)': { limit: 50000 }, '80CCD(2)': { limit_pct_of_salary: 10 },
    '80D': { self_limit: 25000, self_senior_limit: 50000, parents_limit: 25000, parents_senior_limit: 50000 },
    '80TTA': { limit: 10000, for_age_bands: ['below_60'] }, '80TTB': { limit: 50000, for_age_bands: ['60_to_80', '80_plus'] },
    '24(b)_self_occupied': { limit: 200000 }, '24(b)_let_out': { loss_set_off_against_other_heads_limit: 200000 },
  },
  source: src,
};
const newRegime = (slabs, rebate) => ({
  section: '115BAC', default: true, slabs, standard_deduction_salary: 75000,
  professional_tax_allowed: false, exempt_allowances_allowed: false,
  rebate: { section: '87A', ...rebate, marginal_relief: true, not_against: ['stcg_111a', 'ltcg_112a'], source: src },
  surcharge: surchargeNew, surcharge_cap_pct_special: 15, surcharge_marginal_relief: true,
  surcharge_special_incomes: ['stcg_111a', 'ltcg_112a', 'ltcg_other', 'dividends'],
  deductions_allowed: ['80CCD(2)', '80CCH', '24(b)_let_out'],
  deductions: { '80CCD(2)': { limit_pct_of_salary: 14 }, '24(b)_let_out': { loss_set_off_against_other_heads: false } },
  source: src,
});
const gf = { acquired_before: '2018-02-01', fmv_date: '2018-01-31' };
const equity = (from, to, s, l, ex) => ['listed_equity', 'equity_mf'].map((asset_class) => ({
  asset_class, effective: { from, to }, long_term_after_months: 12,
  stcg: { section: '111A', rate_pct: s, uses_unused_basic_exemption: true },
  ltcg: { section: '112A', rate_pct: l, exemption: ex, uses_unused_basic_exemption: true }, grandfathering: gf, source: src }));
const other = (from, to) => [
  { asset_class: 'specified_mf', effective: { from, to }, long_term_after_months: null, acquired_on_or_after: '2023-04-01',
    stcg: { section: '50AA', rate_pct: null }, ltcg: null, source: src },
  ...['debt_mf_other', 'gold', 'unlisted', 'property', 'other'].map((asset_class) => ({
    asset_class, effective: { from, to }, long_term_after_months: 24, stcg: { section: null, rate_pct: null },
    ltcg: { section: '112', rate_pct: 12.5, uses_unused_basic_exemption: true }, source: src })),
  { asset_class: 'listed_bond', effective: { from, to }, long_term_after_months: 12, stcg: { section: null, rate_pct: null },
    ltcg: { section: '112', rate_pct: 12.5, uses_unused_basic_exemption: true }, source: src },
];
const t = (name, input, expected) => ({ name, input, expected, source: src });

const fy2526 = {
  tax_year: '2025-26', act: 'IT Act 1961', period: { from: '2025-04-01', to: '2026-03-31' }, sources,
  rounding: { total_income_to: 10, tax_to: 10, source: src }, cess: { rate_pct: 4, source: src },
  regimes: {
    new: newRegime([{ upto: 400000, rate_pct: 0 }, { upto: 800000, rate_pct: 5 }, { upto: 1200000, rate_pct: 10 },
      { upto: 1600000, rate_pct: 15 }, { upto: 2000000, rate_pct: 20 }, { upto: 2400000, rate_pct: 25 }, { upto: null, rate_pct: 30 }],
    { max_total_income: 1200000, max_rebate: 60000 }),
    old: oldRegime,
  },
  capital_gains: [...equity('2024-07-23', null, 20, 12.5, 125000), ...other('2024-07-23', null)],
  sections: { '80C': { ita_2025: '123' }, '87A': { ita_2025: '156' } },
  tests: [
    t('new: salary 12.75 lakh is nil', { regime: 'new', salary: { gross: 1275000 } }, { total_income: 1200000, total_tax: 0 }),
    t('new: 12,10,000 marginal relief', { regime: 'new', other_income: { other: 1210000 } }, { slab_tax: 61500, rebate: 51500, total_tax: 10400 }),
    t('new: 50,10,000 surcharge relief', { regime: 'new', other_income: { other: 5010000 } }, { surcharge: 7000, total_tax: 1133600 }),
    t('old: 10 lakh', { regime: 'old', other_income: { other: 1000000 } }, { slab_tax: 112500, total_tax: 117000 }),
    t('both: 15 lakh salary, new is lower', { regime: 'both', salary: { gross: 1500000 }, deductions: { '80C': 150000 } },
      { new: { total_tax: 97500 }, old: { total_tax: 210600 }, lower: 'new' }),
  ],
};

const fy2425 = {
  ...fy2526, tax_year: '2024-25', period: { from: '2024-04-01', to: '2025-03-31' },
  regimes: {
    new: newRegime([{ upto: 300000, rate_pct: 0 }, { upto: 700000, rate_pct: 5 }, { upto: 1000000, rate_pct: 10 },
      { upto: 1200000, rate_pct: 15 }, { upto: 1500000, rate_pct: 20 }, { upto: null, rate_pct: 30 }],
    { max_total_income: 700000, max_rebate: 25000 }),
    old: oldRegime,
  },
  capital_gains: [...equity('2018-04-01', '2024-07-22', 15, 10, 100000), ...equity('2024-07-23', null, 20, 12.5, 125000),
    ...other('2024-07-23', null)],
  tests: [
    t('new: 7 lakh is nil', { regime: 'new', other_income: { other: 700000 } }, { slab_tax: 20000, rebate: 20000, total_tax: 0 }),
    t('new: 10 lakh', { regime: 'new', other_income: { other: 1000000 } }, { slab_tax: 50000, total_tax: 52000 }),
  ],
};

for (const p of [fy2526, fy2425]) writeFileSync(new URL(`./${p.tax_year}.json`, import.meta.url), `${JSON.stringify(p, null, 2)}\n`);
