import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkDocumentTotals } from '../src/import/reconcile.js';

const tx = (...amounts) => amounts.map((amount_paise, i) => ({ amount_paise, date: `2026-11-0${i + 1}`, balance_paise: null }));

test('card totals found in the statement text confirm the import', () => {
  const g = checkDocumentTotals(tx(-18600, -8800, 1500000), [18600, 27400, 1500000, 999]);
  assert.equal(g.ok, true);
  assert.equal(g.method, 'document_totals');
});

test('both totals must be printed; a missing credit total does not confirm', () => {
  assert.equal(checkDocumentTotals(tx(-18600, -8800, 1500000), [27400]), null);
});

test('debits only: needs at least 3 transactions, so one small number cannot match by chance', () => {
  assert.equal(checkDocumentTotals(tx(-500, -500), [1000]), null);
  assert.equal(checkDocumentTotals(tx(-500, -500, -1000), [2000])?.ok, true);
  assert.equal(checkDocumentTotals(tx(-500, -500, -1000), []), null);
});
