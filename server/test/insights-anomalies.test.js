// Anomalies: the synthetic year's planted duplicate and unusual charge are found, and nothing else.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectAnomalies, findDuplicates, findUnusual } from '../src/insights/anomalies.js';
import { answers, syntheticReady } from './import-fixtures.js';
import { row, syntheticRows } from './insights-fixtures.js';

test('synthetic year: exactly the planted duplicate and unusual charge', { skip: syntheticReady() }, () => {
  const truth = answers();
  const out = detectAnomalies(syntheticRows());
  const dup = out.filter((a) => a.type === 'duplicate');
  assert.equal(dup.length, 1);
  assert.equal(dup[0].amount_paise, 124900);
  assert.equal(dup[0].date, '2026-02-07');
  assert.ok(truth.duplicates.every((id) => dup[0].evidence_txn_ids.includes(id)));
  const unusual = out.filter((a) => a.type === 'unusual_amount');
  assert.deepEqual(unusual.map((a) => a.evidence_txn_ids[0]), truth.unusual);
  assert.equal(unusual[0].amount_paise, 1649900);
  assert.match(unusual[0].reason, /× the usual/);
  // from/to limit what is reported, not the history used to judge it
  assert.deepEqual(detectAnomalies(syntheticRows(), { from: '2026-03-01', to: '2026-03-31' }), []);
});

test('a duplicate followed by a matching refund is not reported; three in a row are one cluster', () => {
  const refunded = [row('2026-01-10', -50000, 'BOOKMYSHOW', 'Entertainment'), row('2026-01-10', -50000, 'BOOKMYSHOW', 'Entertainment'),
    row('2026-01-14', 50000, 'BOOKMYSHOW', 'Refunds & cashback')];
  assert.deepEqual(findDuplicates(refunded), []);
  const triple = ['2026-02-01', '2026-02-02', '2026-02-03'].map((d) => row(d, -9900, 'UBER', 'Cab & auto'));
  const [d] = findDuplicates(triple);
  assert.equal(d.count, 3);
  assert.equal(d.evidence_txn_ids.length, 3);
  assert.deepEqual(findDuplicates([row('2026-02-01', -9900, 'UBER'), row('2026-02-04', -9900, 'UBER')]), [], '3 days apart');
});

test('unusual: merchant history first, category z-score only for a merchant with little history', () => {
  const usual = ['01', '05', '09', '13'].map((d) => row(`2026-01-${d}`, -30000, 'ZEPTO', 'Groceries'));
  const big = row('2026-01-20', -120000, 'ZEPTO', 'Groceries');      // 4× the median: flagged
  const fine = row('2026-01-22', -80000, 'ZEPTO', 'Groceries');      // 2.7×: not
  const out = findUnusual([...usual, big, fine]);
  assert.deepEqual(out.map((a) => a.evidence_txn_ids[0]), [big.id]);
  assert.equal(out[0].times_usual, 4);

  const category = Array.from({ length: 10 }, (_, i) => row(`2026-02-${String(i + 1).padStart(2, '0')}`, -(40000 + i * 2000), `SHOP ${'ABCDEFGHIJ'[i]}`, 'Shopping'));
  const once = row('2026-02-20', -900000, 'CROMA', 'Shopping');
  const z = findUnusual([...category, once]);
  assert.deepEqual(z.map((a) => a.evidence_txn_ids[0]), [once.id]);
  assert.ok(z[0].z_score > 3.5);

  const ppf = [...Array.from({ length: 12 }, (_, i) => row(`2025-${String(i + 1).padStart(2, '0')}-10`, -500000, 'ELSS SIP', 'Tax-saving investments')),
    row('2026-01-15', -5000000, 'PPF', 'Tax-saving investments')];
  assert.deepEqual(findUnusual(ppf), [], 'investments are not unusual spending');
});
