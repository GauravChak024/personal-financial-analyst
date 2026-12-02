// The tax engine on the fixture rules packs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calc, CalcError, CalcInputError } from '../src/tax/engine/calc.js';
import { roundToMultiple } from '../src/tax/engine/money.js';
import { fixturePack } from './tax-fixtures.js';

const fy26 = fixturePack('2025-26');
const fy25 = fixturePack('2024-25');
const step = (r, key) => r.steps.find((s) => s.key === key);

/** Resolve "regimes.new.deductions.80C" / "capital_gains[3].ltcg" against the pack (keys may contain dots or brackets). */
function resolve(pack, path) {
  let node = pack, rest = path;
  while (rest) {
    const idx = /^\[(\d+)\]\.?/.exec(rest);
    if (idx) { node = node?.[Number(idx[1])]; rest = rest.slice(idx[0].length); continue; }
    const key = Object.keys(node ?? {}).filter((k) => rest === k || rest.startsWith(`${k}.`) || rest.startsWith(`${k}[`))
      .sort((a, b) => b.length - a.length)[0];
    if (key === undefined) return undefined;
    node = node[key];
    rest = rest.slice(key.length).replace(/^\./, '');
  }
  return node;
}

test('rounding: paise dropped, then nearest ₹10 with 5 rounding up (288A/288B)', () => {
  assert.equal(roundToMultiple(123454_99, 10), 123450_00);
  assert.equal(roundToMultiple(123455_00, 10), 123460_00);
  assert.equal(roundToMultiple(5000001_00, 10), 5000000_00);
});

test('new regime boundaries: 12,00,000 nil; 12,10,000 marginal relief; 50,00,001 rounds to no surcharge; 50,00,010 relief', () => {
  const at = (other) => calc(fy26, { regime: 'new', other_income: { other } });
  const r12 = at(1200000);
  assert.deepEqual([r12.slab_tax, r12.rebate, r12.total_tax], [60000, 60000, 0]);
  const r1210 = at(1210000);
  assert.deepEqual([r1210.slab_tax, r1210.rebate, r1210.marginal_relief_87a, r1210.cess, r1210.total_tax], [61500, 51500, 51500, 400, 10400]);
  assert.equal(at(1275000).marginal_relief_87a, 0, 'relief ends where slab tax falls below the excess');
  const r50 = at(5000001);
  assert.deepEqual([r50.total_income, r50.surcharge, r50.total_tax], [5000000, 0, 1123200]);
  const r5001 = at(5000010);
  assert.equal(r5001.total_income, 5000010);
  assert.equal(r5001.surcharge, 7, 'surcharge limited to the ₹10 above 50 lakh, less the ₹3 of extra tax');
  assert.equal(r5001.total_tax, 1123210);
});

test('salary and deductions differ by regime: standard deduction, professional tax, 80C, 80D senior, 24(b)', () => {
  const input = { regime: 'both', age_band: '60_to_80', salary: { gross: 1500000, professional_tax: 2500, exempt_allowances: 100000 },
    house_property: { self_occupied_interest: 250000 }, deductions: { '80C': 200000, '80D': { self: 60000, parents: 30000 }, '80CCH': 0 } };
  const r = calc(fy26, input);
  // old: 15,00,000 − 1,00,000 exempt − 50,000 std − 2,500 PT = 13,47,500; −2,00,000 interest (limit); −1,50,000 80C; −50,000 + 25,000 80D
  assert.equal(r.old.gross_total_income, 1147500);
  assert.equal(r.old.deductions, 225000);
  assert.equal(r.old.total_income, 922500);
  assert.equal(step(r.old, 'home_loan_interest').amount, -200000);
  assert.equal(step(r.old, 'deduction:80C').label, '80C (limited)');
  // new: only the 75,000 standard deduction; PT, exemptions, interest, 80C, 80D not allowed
  assert.equal(r.new.total_income, 1425000);
  assert.equal(step(r.new, 'professional_tax').amount, 0);
  assert.match(step(r.new, 'deduction:80C').label, /not allowed/);
  assert.equal(step(r.new, 'deduction:80CCH').amount, 0);
  assert.equal(r.lower, r.new.total_tax < r.old.total_tax ? 'new' : 'old');
  assert.equal(r.saving, Math.abs(r.new.total_tax - r.old.total_tax));
});

test('80CCD(2): employer NPS within a share of salary; aliases fold into one claim', () => {
  const r = calc(fy26, { regime: 'new', salary: { gross: 1000000, employer_nps: 200000 } });
  assert.equal(step(r, 'deduction:80CCD(2)').amount, -140000, '14% of salary in the new regime');
  const old = calc(fy26, { regime: 'old', salary: { gross: 1000000 }, deductions: { '80CCD(2)': 50000, '24(b)': 10000 } });
  assert.equal(step(old, 'deduction:80CCD(2)').amount, -50000);
  assert.equal(step(old, 'home_loan_interest').amount, -10000);
});

test('special rates: 111A not rebated, unused basic exemption, 112A exemption, deductions never reduce special gains', () => {
  const r = calc(fy26, { regime: 'new', other_income: { other: 200000 }, capital_gains: { stcg_111a: 500000 } });
  assert.deepEqual([r.slab_tax, r.special_tax, r.total_tax], [0, 60000, 62400]);
  const ex = calc(fy26, { regime: 'new', other_income: { other: 2000000 }, capital_gains: { ltcg_112a: 225000, stcg_111a: 100000 } });
  assert.deepEqual([ex.special_tax, ex.total_tax], [32500, 241800]);
  const capped = calc(fy26, { regime: 'old', capital_gains: { stcg_111a: 1000000 }, other_income: { other: 100000 }, deductions: { '80C': 150000 } });
  assert.equal(capped.deductions, 100000, 'Chapter VI-A limited to income at normal rates');
  assert.ok(step(capped, 'deductions_cap'));
  const other = calc(fy26, { regime: 'new', other_income: { other: 2000000 }, capital_gains: { ltcg_other: 100000, stcg_slab: 50000 } });
  assert.equal(other.special_tax, 12500);
  assert.equal(other.normal_income, 2050000);
});

test('surcharge: 25% on slab tax, capped at 15% on special-rate tax and on dividends', () => {
  const r = calc(fy26, { regime: 'new', other_income: { other: 30000000 }, capital_gains: { stcg_111a: 1000000 } });
  assert.deepEqual([r.slab_tax, r.special_tax, r.surcharge, r.total_tax], [8580000, 200000, 2175000, 11393200]);
  const d = calc(fy26, { regime: 'old', other_income: { other: 10000000, dividends: 50000000 } });
  assert.deepEqual([d.slab_tax, d.surcharge, d.total_tax], [17812500, 3290625, 21947250]);
});

test('2024-25: two 112A rates in one year; one exemption, used against the higher rate first', () => {
  const r = calc(fy25, { regime: 'new', other_income: { other: 2000000 },
    capital_gains: { by_rate: [{ head: 'ltcg_112a', rate_pct: 10, amount: 100000 }, { head: 'ltcg_112a', rate_pct: 12.5, amount: 200000 }] } });
  assert.equal(r.special_tax, 9375 + 10000);
  assert.equal(step(r, 'exemption_112a').amount, 125000);
  assert.throws(() => calc(fy25, { capital_gains: { by_rate: [{ head: 'stcg_111a', rate_pct: 17, amount: 1 }] } }), CalcError);
});

test('TDS and advance tax: payable or refund', () => {
  const r = calc(fy26, { regime: 'new', other_income: { other: 1600000 }, tds: 100000, advance_tax: 30000 });
  assert.equal(r.tax_payable_after_tds, 124800 - 130000);
  assert.equal(step(r, 'payable').label, 'Refund due');
});

test('every step names a rule that exists in the pack', () => {
  const r = calc(fy26, { regime: 'both', age_band: '80_plus', salary: { gross: 6000000, professional_tax: 2500 },
    house_property: { self_occupied_interest: 100000 }, other_income: { savings_interest: 20000, dividends: 50000 },
    capital_gains: { stcg_111a: 100000, ltcg_112a: 300000, ltcg_other: 50000 }, deductions: { '80C': 1, '80D': 1, '80CCD(2)': 1 } });
  for (const res of [r.new, r.old]) {
    for (const s of res.steps.filter((x) => x.rule)) assert.notEqual(resolve(fy26, s.rule), undefined, `${s.key}: ${s.rule}`);
  }
  assert.ok(r.old.steps.some((s) => s.rule === 'regimes.old.slabs_by_age.80_plus'));
});

test('bad input is refused with every problem named', () => {
  assert.throws(() => calc(fy26, { salary: { gros: 1 } }), (e) => e instanceof CalcInputError && /salary/.test(e.message));
  assert.throws(() => calc(fy26, { regime: 'both', tds: -5 }), /tds/);
  assert.throws(() => calc(fy26, { capital_gains: { stcg_111a: 1, by_rate: [] } }), /either by_rate/);
});
