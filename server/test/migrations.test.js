import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrate } from '../src/db/index.js';

test('migrations apply once each, even when a lower number lands after a higher one', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pfa-mig-'));
  const db = new DatabaseSync(':memory:');
  writeFileSync(join(dir, '001_a.sql'), 'CREATE TABLE a (x);');
  writeFileSync(join(dir, '003_c.sql'), 'CREATE TABLE c (x);');
  migrate(db, dir);
  writeFileSync(join(dir, '002_b.sql'), 'CREATE TABLE b (x);');   // written in parallel, merged later
  migrate(db, dir);
  migrate(db, dir);                                                  // idempotent
  const versions = db.prepare('SELECT version FROM schema_version ORDER BY version').all().map((r) => r.version);
  assert.deepEqual(versions, [1, 2, 3]);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name IN ('a','b','c')").get().n, 3);
});

test('two migrations with the same number are refused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pfa-mig-'));
  writeFileSync(join(dir, '001_a.sql'), 'CREATE TABLE a (x);');
  writeFileSync(join(dir, '001_b.sql'), 'CREATE TABLE b (x);');
  assert.throws(() => migrate(new DatabaseSync(':memory:'), dir), /share version 1/);
});
