// Rules packs validate, golden tests run, approval is per file hash and refuses a pack whose tests fail.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { taxYearOf } from '../src/lib/dates.js';
import { openDb } from '../src/db/index.js';
import { validatePack } from '../src/tax/pack-schema.js';
import { runPackTests } from '../src/tax/pack-tests.js';
import { createRulesService, RulesError } from '../src/tax/rules.js';
import { fixtureJson, REAL_RULES, realPackYears, tempRulesDir } from './tax-fixtures.js';

test('migration 008: tables and agent views exist', () => {
  const db = openDb(':memory:');
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view')").all().map((r) => r.name);
  for (const n of ['investment_imports', 'mf_transactions', 'cg_lots', 'holdings', 'tax_docs', 'tax_profile',
    'rules_packs', 'v_capital_gains', 'v_holdings']) assert.ok(names.includes(n), n);
});

test('fixture packs validate and pass their golden tests', () => {
  for (const year of ['2024-25', '2025-26']) {
    const v = validatePack(fixtureJson(year), year);
    assert.ok(v.ok, v.problems?.join('; '));
    for (const r of runPackTests(v.pack)) assert.ok(r.ok, `${year} ${r.name}: ${JSON.stringify(r.diffs)} ${r.error ?? ''}`);
  }
});

for (const year of realPackYears()) {
  test(`real pack rules/${year}.json validates and passes every golden test`, () => {
    const v = validatePack(JSON.parse(readFileSync(join(REAL_RULES, `${year}.json`), 'utf8')), year);
    assert.ok(v.ok, v.problems?.join('; '));
    assert.ok(v.pack.tests.length > 0, 'a pack needs golden tests');
    for (const r of runPackTests(v.pack)) assert.ok(r.ok, `${r.name}: ${JSON.stringify(r.diffs)} ${r.error ?? ''}`);
  });
}

test('validation: unknown source, slab order, overlapping ranges, defaults, period, file name', () => {
  const bad = (mutate, pattern) => {
    const json = fixtureJson('2025-26');
    mutate(json);
    const v = validatePack(json, '2025-26');
    assert.equal(v.ok, false, `expected ${pattern}`);
    assert.ok(v.problems.some((p) => pattern.test(p)), `${pattern} not in ${v.problems.join(' | ')}`);
  };
  bad((j) => { j.cess.source = 'nope'; }, /cess\.source: unknown source "nope"/);
  bad((j) => { j.regimes.new.slabs[2].upto = 500000; }, /slabs must ascend/);
  bad((j) => { j.regimes.new.slabs.at(-1).upto = 9e6; }, /last slab must have upto null/);
  bad((j) => { j.capital_gains.push({ ...j.capital_gains[0], effective: { from: '2025-01-01', to: null } }); }, /overlaps/);
  bad((j) => { j.regimes.old.default = true; }, /exactly one regime/);
  bad((j) => { j.period.from = '2025-04-02'; }, /period must be 2025-04-01/);
  bad((j) => { delete j.regimes.new.professional_tax_allowed; }, /professional_tax_allowed/);
  bad((j) => { j.capital_gains[0].asset_class = 'crypto'; }, /asset_class/);
  assert.match(validatePack(fixtureJson('2025-26'), '2024-25').problems.join(), /doesn't match the file name/);
  assert.equal(taxYearOf('2024-07-23'), '2024-25');
  assert.equal(taxYearOf('2025-03-31'), '2024-25');
});

test('rules service: pending → approve → get; an edited file is pending again; failing tests are refused', () => {
  const dir = tempRulesDir();
  const db = openDb(':memory:');
  const rules = createRulesService({ db, rulesDir: dir });
  assert.deepEqual(rules.years(), ['2024-25', '2025-26']);
  const before = rules.list().find((p) => p.tax_year === '2025-26');
  assert.deepEqual([before.valid, before.approved, before.tests_total], [true, false, 5]);
  assert.throws(() => rules.get('2025-26'), (e) => e instanceof RulesError && e.code === 'not_approved');
  assert.equal(rules.forDate('2025-06-01'), null);

  const approved = rules.approve('2025-26');
  assert.deepEqual([approved.approved, approved.tests_passed, approved.tests_total], [true, 5, 5]);
  assert.equal(rules.get('2025-26').pack.tax_year, '2025-26');
  assert.match(rules.forDate('2025-06-01').version, /^2025-26@[0-9a-f]{8}$/);

  // Edit the file: a new hash, so pending again. Break a golden test: approval refused and the run recorded.
  const path = join(dir, '2025-26.json');
  const json = JSON.parse(readFileSync(path, 'utf8'));
  json.tests[0].expected.total_tax = 1;
  writeFileSync(path, JSON.stringify(json));
  assert.equal(rules.status('2025-26').approved, false);
  assert.throws(() => rules.approve('2025-26'), (e) => e.code === 'tests_failed' && e.extra.details.filter((t) => !t.ok).length === 1);
  const after = rules.status('2025-26');
  assert.deepEqual([after.approved, after.tests_passed, after.tests_total], [false, 4, 5]);
  assert.equal(after.results.find((t) => !t.ok).diffs[0].path, 'total_tax');

  writeFileSync(path, '{"tax_year": "2025-26"}');
  assert.equal(rules.status('2025-26').valid, false);
  assert.throws(() => rules.approve('2025-26'), (e) => e.code === 'invalid_pack');
  assert.throws(() => rules.get('2030-31'), (e) => e.code === 'no_pack');
});
