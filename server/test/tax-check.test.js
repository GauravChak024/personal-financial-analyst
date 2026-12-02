// The tax check (Form 16 + capital gains + interest/dividends + manual inputs → both regimes → shortfall).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { sectionLabel } from '../src/tax/deductions.js';
import { CAS, FORM16, PNL, fakeInvestWorker } from './invest-fixtures.js';
import { fixturePack, seedLedger, startTaxApp } from './tax-fixtures.js';

let app, txn;
before(async () => {
  app = await startTaxApp({ investWorker: fakeInvestWorker({ cas: CAS, pnl: PNL, f16: FORM16 }) });
  txn = seedLedger(app.db, [
    ['2025-06-30', 4000, 'SB INTEREST CREDIT', 'Interest'],
    ['2025-09-30', 6000, 'FD INT PAID 0012345', 'Interest'],
    ['2025-08-20', 1500, 'ACH CR INFY DIVIDEND', 'Other income'],
    ['2025-07-05', -50000, 'ELSS SIP AXIS', 'Tax-saving investments'],
    ['2025-07-06', -20000, 'NPS CONTRIBUTION PRAN 1100', 'Tax-saving investments'],
    ['2025-05-01', -18000, 'STAR HEALTH PREMIUM', 'Insurance-Health'],
    ['2025-05-02', -200000, 'RENT MAY', 'Rent'],
    ['2025-12-15', -10000, 'ADVANCE TAX ITNS 280', 'Taxes'],
    ['2024-12-31', 9999, 'SB INTEREST CREDIT', 'Interest'],      // another tax year: left out
  ]);
});
after(() => app.close());

test('before the pack is approved the check refuses with not_approved', async () => {
  const r = await app.api('/api/tax/check?year=2025-26');
  assert.deepEqual([r.status, r.body.code], [409, 'not_approved']);
});

test('tax check: Form 16 + capital gains + interest + manual advance tax → new regime shortfall, every input sourced', async () => {
  assert.equal((await app.api('/api/tax/rules/2025-26/approve', { method: 'POST' })).status, 200);
  for (const [name, key] of [['cas_x.pdf', 'cas'], ['pnl.xlsx', 'pnl'], ['Form16.pdf', 'f16']]) assert.equal((await app.upload(name, key)).status, 201);
  const p = await app.api('/api/tax/profile/2025-26', { method: 'PUT', body: { manual: { advance_tax: 10000 } } });
  assert.equal(p.status, 200);

  const { status, body: c } = await app.api('/api/tax/check?year=2025-26');
  assert.equal(status, 200, JSON.stringify(c));
  assert.equal(c.estimate, true);
  assert.match(c.pack_version, /^2025-26@/);
  assert.deepEqual([c.regime, c.regime_reason], ['new', 'the regime on your Form 16']);
  // 18,00,000 − 75,000 + interest 10,000 + dividend 1,500 + slab gains 20,000 + 111A 3,000 + 112A 52,496.30 → 18,12,000
  assert.equal(c.new.total_income, 1812000);
  assert.equal(c.new.total_tax, 157980);
  assert.deepEqual([c.paid, c.payable, c.refund], [90000, 67980, 0]);

  const src = Object.fromEntries(c.inputs.map((i) => [i.field, i]));
  assert.equal(src['salary.gross'].source.type, 'form16');
  assert.equal(src.tds.amount, 80000);
  assert.deepEqual(src['other_income.savings_interest'].source.txn_ids, [txn[0]]);
  assert.deepEqual(src['other_income.deposit_interest'].source.txn_ids, [txn[1]]);
  assert.deepEqual([src['other_income.dividends'].amount, src['other_income.dividends'].source.txn_ids], [1500, [txn[2]]]);
  assert.equal(src['capital_gains.ltcg_112a'].source.type, 'capital_gains');
  assert.deepEqual([src['deductions.80TTA'].amount, src['deductions.80TTA'].source.type], [4000, 'derived']);
  assert.deepEqual(src.advance_tax, { field: 'advance_tax', amount: 10000, source: { type: 'manual' } });
  assert.equal(c.employer_computation.tax_on_total_income, 140400);
  assert.ok(c.old.steps.some((s) => s.key === 'deduction:80TTA' && s.amount === -4000));
});

test('profile: preferred regime wins; manual inputs override documents; bad input refused', async () => {
  await app.api('/api/tax/profile/2025-26', { method: 'PUT', body: { regime_preference: 'old', manual: { advance_tax: 10000, tds: 85000 } } });
  const c = (await app.api('/api/tax/check?year=2025-26')).body;
  assert.deepEqual([c.regime, c.regime_reason, c.paid], ['old', 'your preference', 95000]);
  assert.equal(c.inputs.filter((i) => i.field === 'tds').length, 1, 'the manual figure replaces the document\'s');
  for (const body of [{ manual: { salary: { gros: 1 } } }, { age_band: 'teen' }, { regime_preference: 'both' }, { manual: { regime: 'new' } }]) {
    assert.equal((await app.api('/api/tax/profile/2025-26', { method: 'PUT', body })).status, 400, JSON.stringify(body));
  }
  assert.equal((await app.api('/api/tax/profile/2025-26')).body.regime_preference, 'old');
});

test('deduction finder: Form 16 claims, transaction candidates, derived 80TTA, hints', async () => {
  const d = (await app.api('/api/tax/deductions?year=2025-26')).body;
  const by = Object.fromEntries(d.candidates.map((c) => [`${c.section}:${c.status}`, c]));
  assert.equal(by['80C:claimed'].amount_paise, 15000000);
  assert.equal(by['80C:candidate'], undefined, 'already claimed in Form 16');
  assert.deepEqual(by['80D:candidate'].source.txn_ids, [txn[5]]);
  assert.equal(by['80CCD(1B):candidate'].amount_paise, 2000000);
  assert.deepEqual([by['80TTA:derived'].amount_paise, by['80TTA:derived'].allowed_in], [400000, ['old']]);
  assert.ok(by['HRA:hint'] && by['advance_tax:hint']);
  const label = sectionLabel({ ...fixturePack('2025-26'), act: 'Income-tax Act, 2025' }, '80C');
  assert.equal(label, '80C (section 123 of the Income-tax Act, 2025)');
  assert.equal(sectionLabel(fixturePack('2025-26'), '80C'), '80C');
});
