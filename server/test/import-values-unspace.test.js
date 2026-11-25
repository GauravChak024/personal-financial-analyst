import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMoney, unspace } from '../src/import/values.js';

test('letter-spaced PDF amounts are joined; two numbers in one cell are not', () => {
  assert.equal(unspace('1 2 8 Dr.'), '128 Dr.');
  assert.deepEqual(parseMoney('1 2 8 Dr.'), { paise: 12800, suffix: 'DR' });
  assert.deepEqual(parseMoney('4 . 3 Dr.'), { paise: 430, suffix: 'DR' });
  assert.equal(parseMoney('100 200'), null);
  assert.deepEqual(parseMoney('1,005.00'), { paise: 100500, suffix: null });
});
