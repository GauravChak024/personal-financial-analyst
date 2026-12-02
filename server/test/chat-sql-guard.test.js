// What the SQL tool refuses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkSql, SqlGuardError } from '../src/chat/sql-guard.js';
import { AGENT_VIEWS, baseTablesOf, sqlAuthorizer } from '../src/chat/sql-policy.js';
import { createSqlRunner } from '../src/chat/sql-runner.js';
import { chatDb, EXPECT } from './chat-fixtures.js';

const forbidden = new Set(['transactions', 'accounts', 'categories', 'providers', 'evidence']);
const check = (sql) => checkSql(sql, { views: AGENT_VIEWS, forbidden });
const refused = (sql, re) => assert.throws(() => check(sql), (e) => e instanceof SqlGuardError && re.test(e.message), sql);

test('text check: one SELECT or WITH over the views passes; the statement comes back as run', () => {
  assert.equal(check('SELECT * FROM v_transactions;  '), 'SELECT * FROM v_transactions');
  assert.equal(check('with m as (select month from v_monthly_category) select * from m'),
    'with m as (select month from v_monthly_category) select * from m');
  // Names inside strings and comments are data, not names.
  check(`SELECT narration FROM v_transactions WHERE narration LIKE '%transactions; DROP TABLE providers%' -- accounts`);
  check(`SELECT /* PRAGMA */ replace(narration, 'UPI/', '') FROM v_transactions`);
});

test('text check: escape attempts are refused with a message the agent can act on', () => {
  refused('SELECT 1; SELECT 2', /one statement/);
  refused('SELECT 1; DELETE FROM v_transactions', /one statement/);
  refused('DELETE FROM transactions', /only SELECT/);
  refused('PRAGMA table_info(transactions)', /only SELECT/);
  refused(`ATTACH DATABASE 'x.db' AS x`, /only SELECT/);
  refused('WITH x AS (SELECT 1) DELETE FROM v_transactions', /read-only/);
  refused('SELECT * FROM transactions', /views instead/);
  refused('SELECT * FROM "Providers"', /views instead/);
  refused('SELECT * FROM [evidence]', /views instead/);
  refused('SELECT * FROM sqlite_master', /get_schema/);
  refused(`SELECT * FROM pragma_table_info('providers')`, /get_schema/);
  refused(`SELECT load_extension('evil')`, /read-only/);
  refused('SELECT * FROM v_transactions WHERE id = ?', /parameters/);
  refused(`SELECT 'unterminated`, /unterminated/);
  refused('SELECT 1 /* never closed', /unterminated/);
  refused('', /one SELECT/);
});

test('authorizer: only the views, their base tables and allowlisted functions; nothing else prepares', () => {
  const { db } = chatDb();
  const baseTables = baseTablesOf(db);
  assert.deepEqual([...baseTables].sort(), ['accounts', 'categories', 'cg_lots', 'holdings', 'investment_imports', 'transactions']);
  db.setAuthorizer(sqlAuthorizer({ baseTables }));
  for (const v of AGENT_VIEWS) db.prepare(`SELECT * FROM ${v}`);
  db.prepare(`SELECT strftime('%Y', date), SUM(amount_paise), ROW_NUMBER() OVER (ORDER BY date) FROM v_transactions GROUP BY date`);
  for (const sql of ['SELECT * FROM providers', 'SELECT * FROM evidence', 'SELECT * FROM sqlite_master',
    `SELECT * FROM pragma_table_info('providers')`, `SELECT load_extension('x')`, `SELECT * FROM json_each('[1]')`,
    `INSERT INTO categories (name, created_at) VALUES ('x', 'y')`, `ATTACH DATABASE ':memory:' AS x`, 'PRAGMA user_version']) {
    assert.throws(() => db.prepare(sql), /not authorized|prohibited/, sql);
  }
});

test('runner: rows as arrays with column names; the row limit truncates', async () => {
  const { db } = chatDb();
  const runner = createSqlRunner({ snapshot: () => db.serialize(), rowLimit: 3 });
  const r = await runner.run(`SELECT category, SUM(out_paise) AS out_paise FROM v_monthly_category
    WHERE category = 'Food delivery' GROUP BY category`);
  assert.equal(r.error, undefined, r.error);
  assert.deepEqual(r.columns, ['category', 'out_paise']);
  assert.deepEqual(r.rows, [['Food delivery', EXPECT.foodDeliveryOut]]);
  assert.equal(r.truncated, false);
  const many = await runner.run('SELECT id FROM v_transactions ORDER BY id');
  assert.deepEqual([many.rows.length, many.truncated], [3, true]);
  const bad = await runner.run('SELECT nope FROM v_transactions');
  assert.match(bad.error, /no such column: nope/);
  const evil = await runner.run('SELECT * FROM providers');
  assert.match(evil.error, /views instead/);
  runner.close();
});

test('runner: a runaway query is killed at the hard timeout and the next query still works', async () => {
  const { db } = chatDb();
  const runner = createSqlRunner({ snapshot: () => db.serialize(), timeoutMs: 700 });
  const t0 = Date.now();
  const r = await runner.run('WITH RECURSIVE r(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM r) SELECT COUNT(*) FROM r');
  const ms = Date.now() - t0;
  assert.equal(r.timed_out, true);
  assert.match(r.error, /longer than 0.7 s/);
  assert.ok(ms < 2500, `stopped in ${ms} ms`);
  const ok = await runner.run('SELECT COUNT(*) AS n FROM v_transactions');
  assert.deepEqual(ok.rows, [[10]]);
  runner.close();
});

test('runner: a database file is opened read-only', async () => {
  const { db } = chatDb();
  const path = join(mkdtempSync(join(tmpdir(), 'pfa-sql-')), 'app.db');
  db.exec(`VACUUM INTO '${path.replaceAll("'", "''")}'`);
  const runner = createSqlRunner({ path });
  const r = await runner.run('SELECT nickname, balance_paise FROM v_accounts ORDER BY id');
  assert.deepEqual(r.rows, [['Salary account', EXPECT.savBalance], ['Card', null]]);
  const w = await runner.run(`WITH x AS (SELECT 1) INSERT INTO categories (name, created_at) VALUES ('x','y')`);
  assert.ok(w.error, 'writes are refused');
  runner.close();
});
