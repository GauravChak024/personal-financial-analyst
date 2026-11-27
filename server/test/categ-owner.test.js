// Money to or from your own name is a transfer (owner.js), and a worker answer of the wrong direction is refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, settingsFrom } from '../src/categorise/cascade.js';
import { fitsDirection } from '../src/categorise/categories.js';
import { ownerMatcher, validateOwnerNames } from '../src/categorise/owner.js';

test('owner names: cut-short and initial forms match; one word, other people and narrations do not', () => {
  const own = ownerMatcher(['Asha Verma']);
  for (const cp of ['ASHA VERMA', 'ASHA VE', 'A VERMA', 'MRS ASHA VERMA', 'asha  verma']) assert.ok(own({ counterparty: cp }), cp);
  for (const cp of ['ASHA', 'ASHA SINGH', 'A V', 'ASHA VERMA KUMAR', 'VERMA ASHA', null]) assert.ok(!own({ counterparty: cp }), String(cp));
  assert.ok(!own({ counterparty: null, narration: 'SALARY ASHA VERMA' }));
  assert.ok(!ownerMatcher([])({ counterparty: 'ASHA VERMA' }));
});

test('owner names: validation wants first and last name, at most five', () => {
  assert.deepEqual(validateOwnerNames([' Asha  Verma ', 'Asha Verma']), { names: ['Asha Verma'] });
  assert.match(validateOwnerNames(['Asha']).error, /first and last/);
  assert.match(validateOwnerNames('Asha Verma').error, /list/);
  assert.match(validateOwnerNames(Array(6).fill('A B')).error, /up to 5/);
});

test('direction: money out is never income, money in is never spending', () => {
  assert.ok(fitsDirection('expense', -100) && !fitsDirection('income', -100));
  assert.ok(fitsDirection('income', 100) && !fitsDirection('expense', 100));
  assert.ok(fitsDirection('investment', -1) && fitsDirection('investment', 1) && fitsDirection(null, 1));

  const settings = settingsFrom({});
  const allowed = new Map([[4, 'expense'], [5, 'income']]);
  const ask = (category_id, amountPaise) => decide({ source: 'llm', category_id, confidence: 0.95 }, { settings, labelCount: 100, allowed, amountPaise });
  assert.equal(ask(5, -2000).category_id, null);      // a payment labelled income: no answer, to review
  assert.equal(ask(4, -2000).category_id, 4);
  assert.equal(ask(4, 2000).category_id, null);
});
