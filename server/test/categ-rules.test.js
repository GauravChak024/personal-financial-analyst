// The rules engine (pure).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileRules, firstMatch, validateRule } from '../src/categorise/rules.js';

const t = (narration, amount_paise, extra = {}) => ({ narration, amount_paise, account_id: 1, channel: null, counterparty: null, upi_handle: null, ...extra });
const rule = (id, category_id, fields, priority = 100) => ({ id, category_id, priority, enabled: 1, narration_contains: null,
  counterparty: null, upi_handle: null, channel: null, account_id: null, direction: null, min_amount_paise: null, max_amount_paise: null, ...fields });

test('first match by priority, then age; every condition must hold', () => {
  const rules = compileRules([
    rule(1, 10, { narration_contains: 'swiggy' }),
    rule(2, 11, { narration_contains: 'swiggy instamart' }, 50),        // more specific, higher priority
    rule(3, 12, { counterparty: 'ramesh kulkarni', direction: 'debit', min_amount_paise: 2000000 }),
    rule(4, 13, { channel: 'atm' }),
    rule(5, 14, { narration_contains: 'netflix' }),
    { ...rule(6, 15, { narration_contains: 'netflix' }, 1), enabled: 0 },  // disabled: ignored
  ]);
  assert.equal(firstMatch(rules, t('UPI/DR/1/SWIGGY INSTAMART/YESB/x@ybl', -50000)).category_id, 11);
  assert.equal(firstMatch(rules, t('UPI-SWIGGY-swiggy@ybl-HDFC', -50000)).category_id, 10);
  assert.equal(firstMatch(rules, t('UPI rent', -2500000, { counterparty: 'RAMESH KULKARNI' })).category_id, 12);
  assert.equal(firstMatch(rules, t('UPI rent', -500000, { counterparty: 'RAMESH KULKARNI' })), null, 'below the minimum');
  assert.equal(firstMatch(rules, t('UPI refund', 2500000, { counterparty: 'RAMESH KULKARNI' })), null, 'a credit, not a debit');
  assert.equal(firstMatch(rules, t('ATM WDL/S1CN1/CANARA', -300000, { channel: 'ATM' })).category_id, 13);
  assert.equal(firstMatch(rules, t('NETFLIX.COM  MUMBAI', -64900)).category_id, 14, 'case and spacing ignored');
  assert.equal(firstMatch(rules, t('SALARY', 100)), null);
});

test('a regex-looking pattern is a plain substring', () => {
  const rules = compileRules([rule(1, 10, { narration_contains: '(a+)+$' })]);
  assert.equal(firstMatch(rules, t('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa!', -1)), null);
  assert.equal(firstMatch(rules, t('x (a+)+$ y', -1)).category_id, 10);
});

test('validation', () => {
  assert.throws(() => validateRule({ category_id: 3 }), /at least one condition/);
  assert.throws(() => validateRule({ narration_contains: 'x', category_id: 3 }), /at least 3/);
  assert.throws(() => validateRule({ counterparty: 'A', min_amount_paise: 5, max_amount_paise: 1, category_id: 3 }), /exceed/);
  assert.throws(() => validateRule({ counterparty: 'A', direction: 'sideways', category_id: 3 }), /direction/);
  assert.deepEqual(validateRule({ channel: ' upi ', category_id: '3' }), { channel: 'UPI', category_id: 3 });
});

