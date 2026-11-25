import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DATE_FORMATS, parseDate } from '../src/import/values.js';

test('month-name dates with dashes (01-Apr-2025) parse on the Node side too', () => {
  assert.deepEqual(parseDate('01-Apr-2025', '%d-%b-%Y'), { date: '2025-04-01', time: null });
  assert.deepEqual(parseDate('1-apr-25', '%d-%b-%y'), { date: '2025-04-01', time: null });
  assert.deepEqual(parseDate('01 Apr 25', '%d %b %y'), { date: '2025-04-01', time: null });
  assert.equal(parseDate('31-Feb-2025', '%d-%b-%Y'), null);
  assert.ok(DATE_FORMATS.includes('%d-%b-%Y'));
});
