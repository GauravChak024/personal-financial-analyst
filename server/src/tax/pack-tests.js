// Runs a rules pack's own test cases through the calculator.
import { calc } from './engine/calc.js';

/** Paths where `actual` differs from the partial `expected`: [{ path, expected, actual }]. */
function diffPartial(actual, expected, path = '') {
  if (expected !== null && typeof expected === 'object' && !Array.isArray(expected)) {
    return Object.entries(expected).flatMap(([k, v]) => diffPartial(actual?.[k], v, path ? `${path}.${k}` : k));
  }
  return Object.is(actual, expected) ? [] : [{ path, expected, actual: actual ?? null }];
}

/** → [{ name, ok, diffs, error? }] */
export function runPackTests(pack) {
  return pack.tests.map((t) => {
    try {
      const diffs = diffPartial(calc(pack, t.input), t.expected);
      return { name: t.name, ok: diffs.length === 0, diffs };
    } catch (e) {
      return { name: t.name, ok: false, diffs: [], error: e.message };
    }
  });
}
