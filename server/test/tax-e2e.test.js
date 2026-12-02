// The made-up tax year through the real rules packs and the real Python worker. Runs only when asked for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createWorkerClient } from '../src/worker/client.js';
import { ROOT } from '../src/config.js';
import { REAL_RULES, seedLedger, startTaxApp } from './tax-fixtures.js';

const DIR = join(ROOT, 'evals', 'synthetic', 'out', 'seed7');
const TAX = join(DIR, 'tax');

test('synthetic tax year 2025-26: documents → tax check shortfall exact to the rupee', { timeout: 300_000 }, async (t) => {
  if (process.env.PFA_TAX_E2E !== '1') return t.skip('set PFA_TAX_E2E=1 (and PFA_WORKER_URL) to run against the real worker');
  if (!existsSync(join(TAX, 'expected.json'))) return t.skip('run: python -m evals.synthetic.tax_year');
  const expected = JSON.parse(readFileSync(join(TAX, 'expected.json'), 'utf8'));
  // The real packs, approved in this in-memory db only.
  const app = await startTaxApp({ rulesDir: REAL_RULES,
    investWorker: createWorkerClient({ baseUrl: process.env.PFA_WORKER_URL ?? 'http://127.0.0.1:8711' }) });
  const timings = {};
  try {
    const approve = await app.api('/api/tax/rules/2025-26/approve', { method: 'POST' });
    assert.equal(approve.status, 200, JSON.stringify(approve.body));

    const interest = readFileSync(join(DIR, 'truth.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
      .filter((r) => r.category === 'Interest' && r.when >= '2025-04-01' && r.when < '2026-04-01');
    seedLedger(app.db, interest.map((r) => [r.when.slice(0, 10), r.amount_paise / 100, r.narration, 'Interest']));

    for (const [file, kind] of [['cas.pdf', 'cas'], ['broker_pnl.xlsx', 'broker_pnl'], ['form16.pdf', 'form16']]) {
      const started = Date.now();
      const r = await app.upload(file, readFileSync(join(TAX, file)), kind);
      timings[kind] = Date.now() - started;
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.equal(r.body.import.status, 'committed', `${file}: ${JSON.stringify(r.body.import.checks ?? r.body.import.error)}`);
    }

    const gains = (await app.api('/api/capital-gains?year=2025-26')).body;
    assert.deepEqual([gains.taxable_by_head.stcg_111a.paise, gains.taxable_by_head.ltcg_112a.paise, gains.taxable_by_head.stcg_slab.paise],
      [expected.inputs.stcg_111a_paise.value, expected.inputs.ltcg_112a_paise.value, expected.inputs.stcg_slab_paise.value]);
    assert.equal(gains.lots.length, expected.lots.length);

    const started = Date.now();
    const c = (await app.api('/api/tax/check?year=2025-26')).body;
    timings.check = Date.now() - started;
    assert.equal(c.regime, expected.regime);
    assert.equal(c.new.total_income * 100, expected.working.total_income);
    assert.equal(c.total_tax * 100, expected.total_tax_paise);
    assert.equal(c.payable * 100, expected.shortfall_paise, `shortfall ₹${c.payable} vs expected ₹${expected.shortfall_paise / 100}`);
    t.diagnostic(`timings ms: ${JSON.stringify(timings)}; shortfall ₹${c.payable}; total tax ₹${c.total_tax}`);
  } finally {
    app.close();
  }
});
