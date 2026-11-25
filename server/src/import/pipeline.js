// Importing a statement: read it, find its layout, apply it, check every balance, save. A file that passes is saved at once;
// one that doesn't waits for the user. Nothing is ever half saved.
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, extname } from 'node:path';
import { ConflictError, ValidationError, WorkerError } from '../lib/errors.js';
import { modelFor } from '../providers/targets.js';
import { tx } from '../db/index.js';
import { createAccountsRepo } from './accounts.js';
import { fileHash, txnHashes } from './dedupe.js';
import { parseNarration } from './narration.js';
import { applyProfile, moveHeader, ProfileError } from './profile-apply.js';
import { checkDocumentTotals, checkTotals, chronological, reconcile, totals } from './reconcile.js';
import { createImportRepo } from './repo.js';
import { planTransfers } from './transfers.js';

const FILE_TYPES = ['csv', 'xls', 'xlsx', 'pdf'];
const INFER_ROWS = 30;            // enough to see a layout
const REPORT_ROWS = 50;           // cap on rows echoed back in a report (skipped / failing)
const NEEDS_USER = new Set(['password_protected']);   // not recorded: the user uploads an open (unprotected) copy

const alreadyImported = (id) => new ConflictError('this file is already imported', { code: 'already_imported', import_id: id });

// onCommitted(importId): optional hook run after a commit succeeds (categorise the new rows). Never blocks it.
export function createImportPipeline({ db, worker, providers, uploadsDir, onCommitted = null }) {
  const repo = createImportRepo(db);
  const accounts = createAccountsRepo(db);

  async function upload({ accountId, fileName, bytes }) {
    const account = accounts.get(accountId);
    if (!account) throw new ValidationError('account_id: unknown account');
    const ext = extname(fileName ?? '').slice(1).toLowerCase();
    if (!FILE_TYPES.includes(ext)) throw new ValidationError('file: CSV, XLS, XLSX or PDF only');
    if (!bytes?.length) throw new ValidationError('file: empty');

    const hash = fileHash(bytes);
    const done = repo.committedByHash(hash);
    if (done) throw alreadyImported(done.id);
    const path = saveUpload(uploadsDir, hash, ext, bytes);
    return read({ account, path, base: { account_id: account.id, file_hash: hash, file_name: String(fileName).slice(0, 200) } });
  }

  /** Extract → layout → gate → stage, for a saved upload. rejected: a layout that read this file wrongly (reinfer). */
  async function read({ account, path, base, rejected = null }) {
    let extracted, sheet, layout;
    try {
      extracted = await worker.extract({ path });
      sheet = pickSheet(extracted.sheets);
      if (!sheet) return failed(base, 'no transaction table found in the file', 'no_table');
      base.layout_fingerprint = sheet.fingerprint ?? null;
      layout = await chooseProfile(sheet, account, rejected);
    } catch (e) {
      if (e instanceof WorkerError && !NEEDS_USER.has(e.code)) return failed(base, e.message, e.code, rejected?.header_line ? { rejected } : null);
      throw e;
    }

    let parsed;
    try {
      parsed = applyProfile(sheet.rows, layout.profile, { rowPages: sheet.row_pages ?? null });
    } catch (e) {
      if (e instanceof ProfileError) return failed(base, `the layout profile doesn't fit this file: ${e.message}`, e.code, layoutReport(layout));
      throw e;
    }

    const { txns, reversed } = chronological(parsed.txns);
    let gate = reconcile(txns, parsed);
    if (gate.method === 'none' && !gate.failing.length) {
      gate = checkDocumentTotals(txns, extracted.document_amounts_paise) ?? gate;   // card statement summary
    }
    const hashes = txnHashes(account.id, txns);
    const existing = repo.existingHashes(hashes);
    const staged = txns.map((t, i) => ({ ...t, ...parseNarration(t.narration, { accountType: account.type }), txn_hash: hashes[i] }));
    const mismatch = accountWarnings(sheet.rows, layout.profile, account);
    const report = {
      kind: extracted.kind, sheet: sheet.name, fingerprint: sheet.fingerprint ?? null,
      warnings: [...(extracted.warnings ?? []), ...mismatch],
      account_mismatch: mismatch.length > 0,
      ...layoutReport(layout),
      parse: { transactions: txns.length, continuation: parsed.continuation, blank: parsed.blank, opening: parsed.opening,
        skipped: parsed.skipped.length, skipped_rows: parsed.skipped.slice(0, REPORT_ROWS),
        errors: parsed.errors.slice(0, REPORT_ROWS) },
      order: reversed ? 'newest_first' : 'oldest_first',
      reconcile: { ...gate, failing: gate.failing.slice(0, REPORT_ROWS), failing_total: gate.failing.length },
      totals: totals(txns),
      dedupe: { new: hashes.length - existing.size, duplicate: existing.size },
      preview: staged.slice(0, 10).map(previewRow),
    };
    const id = repo.createImport({ ...base, status: 'needs_review', rows: txns.length, rows_duplicate: existing.size,
      report, staged });
    // Auto-commit only when the gate passed and nothing suggests the wrong account (the gate can't see that).
    if (gate.ok && !report.account_mismatch) commitNow(repo.getImport(id), report, { verified: true });
    return detail(id);
  }

  /** Save a waiting import: with the statement's totals if it has no balance column, or with a note that overrides the check. */
  function commit(id, { note, statement_totals } = {}) {
    const imp = repo.getImport(id);
    if (!imp) return null;
    if (imp.status !== 'needs_review') throw new ValidationError(`this import is ${imp.status.replace('_', ' ')}`);
    const report = imp.report;
    const hasNote = typeof note === 'string' && note.trim().length > 0;
    if (hasNote && note.length > 500) throw new ValidationError('note: up to 500 chars');
    if (report.account_mismatch && !hasNote) {
      throw new ValidationError('note: the file names a different account, so confirm with a note that this is the right one');
    }
    if (statement_totals !== undefined && statement_totals !== null) {
      if (report.reconcile.method !== 'none') throw new ValidationError('statement totals are only for exports without a running balance');
      const check = checkTotals(imp.staged, validTotals(statement_totals));
      if (!check.ok) {
        throw new ValidationError(`totals don't match the parsed rows: debits ${fmtDiff(check.diff.debits_paise)}, ` +
          `credits ${fmtDiff(check.diff.credits_paise)}`);
      }
      report.reconcile = { ...report.reconcile, ok: true, method: 'totals', hint: null, totals_check: check };
      commitNow(imp, report, { verified: true, note: hasNote ? note.trim() : null });
      return detail(id);
    }
    if (!hasNote) throw new ValidationError('note: required to commit an import that did not pass the reconciliation gate');
    // A passed gate (held only for the account check) still verifies the profile; an override doesn't.
    commitNow(imp, report, { verified: !!report.reconcile.ok, note: note.trim() });
    return detail(id);
  }

  /** Undo a committed import: its transactions go, the file can be imported again. One transaction. */
  function undo(id, { note } = {}) {
    const imp = repo.getImport(id);
    if (!imp) return null;
    if (imp.status !== 'committed') throw new ValidationError(`only a committed import can be undone (this one is ${imp.status.replace('_', ' ')})`);
    if (note !== undefined && (typeof note !== 'string' || note.length > 500)) throw new ValidationError('note: up to 500 chars');
    const removed = tx(db, () => repo.undoImport(id, note?.trim() || null));
    return { ...detail(id), rows_removed: removed };
  }

  /** Read a file again, telling the model which layout was wrong. The old import is dropped only if this one can be used. */
  async function reinfer(id) {
    const imp = repo.getImport(id);
    if (!imp) return null;
    if (!['needs_review', 'failed'].includes(imp.status)) throw new ValidationError(`only an import in review or a failed one can be read again (this one is ${imp.status.replace('_', ' ')})`);
    const done = repo.committedByHash(imp.file_hash);
    if (done) throw alreadyImported(done.id);
    const path = savedUpload(uploadsDir, imp.file_hash, extname(imp.file_name ?? '').slice(1).toLowerCase());
    if (!path) throw new ValidationError('the uploaded file is gone: upload it again');
    const next = await read({ account: accounts.get(imp.account_id), path, rejected: imp.report?.profile ?? imp.report?.rejected ?? {},
      base: { account_id: imp.account_id, file_hash: imp.file_hash, file_name: imp.file_name } });
    if (next.status !== 'failed' && imp.status === 'needs_review') discard(id);
    return next;
  }

  function discard(id) {
    const imp = repo.getImport(id);
    if (!imp) return null;
    if (imp.status !== 'needs_review') throw new ValidationError(`this import is ${imp.status.replace('_', ' ')}`);
    repo.finishImport(id, { status: 'discarded', report: imp.report });
    return detail(id);
  }

  // ── steps ───────────────────────────────────────────────────────────────
  async function chooseProfile(sheet, account, rejected = null) {
    const known = sheet.fingerprint && !rejected ? repo.getProfile(sheet.fingerprint) : null;
    if (known?.verified) return { profile: moveHeader(sheet.rows, known.profile), source: 'verified' };   // no LLM call
    if (sheet.header_guess === null || sheet.header_guess === undefined) {
      throw new WorkerError('no header row found in the file', 'no_table', 422);
    }
    const r = await worker.inferLayout({ rows: sheet.rows.slice(0, INFER_ROWS), header_guess: sheet.header_guess,
      llm: modelFor(providers, 'categorisation', { rows: true }).llm, ...(rejected?.header_line ? { rejected } : {}) });
    if (sheet.fingerprint) repo.saveProfile(sheet.fingerprint, r.profile, { bankHint: account.bank });
    return { profile: r.profile, source: 'llm', reread: !!rejected, masked_sample: r.masked_sample ?? null, llm: r.llm ?? null };
  }

  function commitNow(imp, report, { verified, note = null }) {
    try {
      tx(db, () => {
        const added = repo.insertTransactions(imp.account_id, imp.id, imp.staged);
        const duplicate = imp.staged.length - added;
        report.dedupe = { new: added, duplicate };
        repo.finishImport(imp.id, { status: 'committed', rowsAdded: added, rowsDuplicate: duplicate, report, note });
        if (verified && imp.layout_fingerprint) {
          repo.saveProfile(imp.layout_fingerprint, report.profile, { verified: true, replace: !!report.profile_reread });
        }
        if (imp.staged.length) {
          const candidates = repo.transferCandidates(imp.staged[0].date, imp.staged.at(-1).date);
          repo.markTransfers(planTransfers(candidates, accounts.all()));
        }
      });
      onCommitted?.(imp.id);
    } catch (e) {
      if (/UNIQUE constraint failed: imports\.file_hash/.test(e.message)) {
        throw alreadyImported(repo.committedByHash(imp.file_hash)?.id ?? null);
      }
      throw e;
    }
  }

  function failed(base, error, code, report = null) {
    return detail(repo.createImport({ ...base, status: 'failed', error, error_code: code, report }));
  }

  /** What the browser sees: never the staged rows in full, never the file path. */
  function detail(id) {
    const imp = repo.getImport(id);
    if (!imp) return null;
    const { staged, file_hash, ...rest } = imp;
    return rest;
  }

  return { upload, reinfer, commit, discard, undo, detail, list: repo.listImports };
}

// ── helpers ───────────────────────────────────────────────────────────────
function saveUpload(dir, hash, ext, bytes) {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${hash}.${ext}`);
  if (!existsSync(path)) writeFileSync(path, bytes);
  return path.replace(/\\/g, '/');
}

const savedUpload = (dir, hash, ext) => {
  const path = join(dir, `${hash}.${ext}`);
  return existsSync(path) ? path.replace(/\\/g, '/') : null;
};

/** The first sheet with a guessed header; a workbook's cover sheets are skipped. */
function pickSheet(sheets = []) {
  return sheets.find((s) => Array.isArray(s.rows) && s.rows.length && s.header_guess !== null && s.header_guess !== undefined)
    ?? null;
}

function layoutReport(layout) {
  return { profile_source: layout.source, profile: layout.profile, profile_reread: !!layout.reread, masked_sample: layout.masked_sample ?? null,
    llm: layout.llm ?? null };
}

const previewRow = (t) => ({ line: t.line, date: t.date, narration: t.narration, amount_paise: t.amount_paise,
  balance_paise: t.balance_paise, channel: t.channel, counterparty: t.counterparty });

/** A masked account number above the header that doesn't match the chosen account suggests the wrong account. */
function accountWarnings(rows, profile, account) {
  if (!account.last4) return [];
  const found = new Set();
  for (const row of rows.slice(0, Math.max(0, profile.header_line - 1))) {
    for (const c of row ?? []) for (const m of String(c ?? '').matchAll(/[X*]{2,}\s?(\d{4})\b/gi)) found.add(m[1]);
  }
  if (!found.size || found.has(account.last4)) return [];
  return [`the file mentions an account ending ${[...found].join(', ')}, but it is being imported into ` +
    `"${account.nickname}" (ending ${account.last4})`];
}

function validTotals(t) {
  const out = {};
  for (const k of ['debits_paise', 'credits_paise']) {
    if (!Number.isSafeInteger(t?.[k]) || t[k] < 0) throw new ValidationError(`statement_totals.${k}: a non-negative integer (paise)`);
    out[k] = t[k];
  }
  return out;
}

function fmtDiff(p) {
  if (p === 0) return 'match';
  const a = Math.abs(p);
  return `off by ₹${Math.trunc(a / 100)}.${String(a % 100).padStart(2, '0')} (${p > 0 ? 'parsed more' : 'parsed less'})`;
}
