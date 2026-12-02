// Loads the rules packs and remembers which versions the user approved. An edited pack needs approval again.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { taxYearOf } from '../lib/dates.js';
import { AppError } from '../lib/errors.js';
import { sha256 } from '../lib/hash.js';
import { validatePack } from './pack-schema.js';
import { runPackTests } from './pack-tests.js';

const STATUS = { no_pack: 404, invalid_pack: 422, tests_failed: 422, not_approved: 409 };

/** A pack the engines can't use. code: no_pack, invalid_pack, not_approved or tests_failed. */
export class RulesError extends AppError {
  constructor(message, code, details = null) {
    super(message, { status: STATUS[code], code, details });
  }
}

const FILE = /^(\d{4}-\d{2})\.json$/;
const now = () => new Date().toISOString();

export function createRulesService({ db, rulesDir }) {
  const approvedRow = (year, hash) =>
    db.prepare('SELECT * FROM rules_packs WHERE tax_year = ? AND file_hash = ?').get(year, hash) ?? null;

  /** Read and validate one year's file. → { tax_year, file_hash, version, valid, problems, pack } */
  function read(year) {
    const path = join(rulesDir, `${year}.json`);
    if (!existsSync(path)) throw new RulesError(`no rules pack for tax year ${year}`, 'no_pack');
    const bytes = readFileSync(path);
    const hash = sha256(bytes);
    let json;
    try {
      json = JSON.parse(bytes.toString('utf8'));
    } catch (e) {
      return { tax_year: year, file_hash: hash, version: `${year}@${hash.slice(0, 8)}`, valid: false, problems: [`not JSON: ${e.message}`] };
    }
    const v = validatePack(json, year);
    return { tax_year: year, file_hash: hash, version: `${year}@${hash.slice(0, 8)}`, valid: v.ok,
      problems: v.ok ? [] : v.problems, pack: v.ok ? v.pack : null };
  }

  function status(year) {
    const r = read(year);
    const row = approvedRow(year, r.file_hash);
    const { pack, ...rest } = r;
    return { ...rest, act: pack?.act ?? null, period: pack?.period ?? null, unverified: pack?.unverified ?? [],
      approved: !!row?.approved_at, approved_at: row?.approved_at ?? null,
      tests_passed: row?.tests_passed ?? null, tests_total: row?.tests_total ?? pack?.tests.length ?? null,
      results: row?.results_json ? JSON.parse(row.results_json) : null };
  }

  const years = () => (existsSync(rulesDir) ? readdirSync(rulesDir) : [])
    .map((f) => FILE.exec(f)?.[1]).filter(Boolean).sort();

  /** The approved pack for a tax year, with its version. Throws RulesError otherwise. */
  function get(year) {
    const r = read(year);
    if (!r.valid) throw new RulesError(`the ${year} rules pack is invalid`, 'invalid_pack', r.problems);
    if (!approvedRow(year, r.file_hash)?.approved_at) {
      throw new RulesError(`the ${year} rules pack is not approved yet (Tax page → Rules → Approve)`, 'not_approved');
    }
    return { pack: r.pack, version: r.version };
  }

  return {
    years,
    get,
    /** Every pack on disk with its validation, approval and last test run. */
    list: () => years().map(status),
    status,

    /** Run the golden tests; record the run; approve only when every test passes. */
    approve(year) {
      const r = read(year);
      if (!r.valid) throw new RulesError(`the ${year} rules pack is invalid`, 'invalid_pack', r.problems);
      const results = runPackTests(r.pack);
      const passed = results.filter((t) => t.ok).length;
      const ok = passed === results.length && results.length > 0;
      db.prepare(`INSERT INTO rules_packs (tax_year, file_hash, approved_at, tests_passed, tests_total, results_json)
          VALUES (?,?,?,?,?,?) ON CONFLICT(tax_year, file_hash) DO UPDATE SET approved_at = excluded.approved_at,
          tests_passed = excluded.tests_passed, tests_total = excluded.tests_total, results_json = excluded.results_json`)
        .run(year, r.file_hash, ok ? now() : null, passed, results.length, JSON.stringify(results));
      if (!ok) {
        const why = results.length ? `${results.length - passed} of ${results.length} golden tests failed` : 'it has no golden tests';
        throw new RulesError(`not approved: ${why}`, 'tests_failed', results);
      }
      return status(year);
    },

    /** The approved pack for the tax year a date falls in, or null when there is none (no throw). */
    forDate(date) {
      try { return get(taxYearOf(date)); } catch (e) {
        if (e instanceof RulesError) return null;
        throw e;
      }
    },
  };
}
