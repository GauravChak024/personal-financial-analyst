// The per-row reconciliation gate, on hand-made rows and on every synthetic statement.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyProfile } from '../src/import/profile-apply.js';
import { checkTotals, chronological, reconcile, totals } from '../src/import/reconcile.js';
import { FILES, LAYOUT_OF, PROFILES, readRows, syntheticReady, truth, truthFor } from './import-fixtures.js';

const skip = syntheticReady();
const t = (line, date, amount, balance) => ({ line, date, amount_paise: amount, balance_paise: balance, narration: `row ${line}` });

test('a clean chain passes; the first row anchors it', () => {
  const r = reconcile([t(2, '2025-04-01', 5000, 15000), t(3, '2025-04-02', -2000, 13000), t(4, '2025-04-03', 1, 13001)]);
  assert.equal(r.ok, true);
  assert.equal(r.checked, 2);
  assert.equal(r.anchor, 'first_row');
});

test('an opening-balance row lets the first transaction be checked too', () => {
  const r = reconcile([t(3, '2025-04-01', 5000, 15001)], { opening: { line: 2, balance_paise: 10000 } });
  assert.equal(r.ok, false);
  assert.deepEqual(r.failing.map((f) => [f.line, f.expected_balance_paise, f.diff_paise]), [[3, 15000, 1]]);
});

test('one wrong amount is reported once, not as a cascade', () => {
  const rows = [t(2, '2025-04-01', 0, 10000), t(3, '2025-04-02', -999, 9000), t(4, '2025-04-03', -1000, 8000), t(5, '2025-04-04', 500, 8500)];
  const r = reconcile(rows);
  assert.deepEqual(r.failing.map((f) => f.line), [3]);
  assert.equal(r.failing[0].diff_paise, -1);
});

test('debit and credit swapped is spotted and explained', () => {
  const r = reconcile([t(2, '2025-04-01', 0, 10000), t(3, '2025-04-02', 1000, 9000), t(4, '2025-04-03', -500, 9500)]);
  assert.equal(r.ok, false);
  assert.match(r.hint, /swapped/);
});

test('parse failures and missing balances fail the gate', () => {
  const r = reconcile([t(2, '2025-04-01', 0, 10000), t(4, '2025-04-03', -100, null), t(5, '2025-04-04', -100, 9800)],
    { errors: [{ line: 3, reason: 'amount is not a number' }] });
  assert.deepEqual(r.failing.map((f) => [f.line, f.reason]), [[3, 'amount is not a number'], [4, 'balance missing']]);
  assert.equal(r.ok, false);
});

test('newest-first statements are put in date order before checking', () => {
  const { txns, reversed } = chronological([t(3, '2025-04-02', -2000, 13000), t(2, '2025-04-01', 5000, 15000)]);
  assert.equal(reversed, true);
  assert.equal(reconcile(txns).ok, true);
});

test('no balance column: method none, needs statement totals', () => {
  const rows = [t(2, '2025-04-01', -1000, null), t(3, '2025-04-02', 300, null)];
  const r = reconcile(rows);
  assert.equal(r.method, 'none');
  assert.equal(r.ok, false);
  assert.deepEqual(totals(rows), { count: 2, debits_paise: 1000, credits_paise: 300, net_paise: -700, first_date: '2025-04-01', last_date: '2025-04-02' });
  assert.equal(checkTotals(rows, { debits_paise: 1000, credits_paise: 300 }).ok, true);
  assert.deepEqual(checkTotals(rows, { debits_paise: 1001, credits_paise: 300 }).diff, { debits_paise: -1, credits_paise: 0 });
});

for (const key of Object.keys(FILES)) {
  test(`synthetic ${key}: 100% reconciled`, { skip }, () => {
    const parsed = applyProfile(readRows(FILES[key]), PROFILES[LAYOUT_OF[key]]);
    const { txns } = chronological(parsed.txns);
    const r = reconcile(txns, parsed);
    if (key === 'cc') {
      // The card export has no balance: it passes on the statement totals (here, from the ground truth).
      assert.equal(r.method, 'none');
      const exp = truthFor('cc', truth());
      const expected = { debits_paise: -exp.filter((x) => x.amount_paise < 0).reduce((s, x) => s + x.amount_paise, 0),
        credits_paise: exp.filter((x) => x.amount_paise > 0).reduce((s, x) => s + x.amount_paise, 0) };
      assert.equal(checkTotals(txns, expected).ok, true);
    } else {
      assert.equal(r.ok, true, JSON.stringify(r.failing.slice(0, 3)));
      assert.equal(r.checked, txns.length - 1);
    }
  });
}
