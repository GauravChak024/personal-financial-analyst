// Test helpers for the import tests.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { WorkerError } from '../src/lib/errors.js';
import { ROOT } from '../src/config.js';

export const SEED_DIR = join(ROOT, 'evals', 'synthetic', 'out', 'seed7');
export const STATEMENTS = join(SEED_DIR, 'statements');
const PYTHON = join(ROOT, '.venv', 'Scripts', 'python.exe');

export const FILES = {
  hdfc1: 'hdfc_savings_2025-04_2025-10.csv',
  hdfc2: 'hdfc_savings_2025-10_2026-03.csv',
  sbi: 'sbi_savings_fy2025-26.xlsx',
  canara: 'canara_savings_fy2025-26.csv',
  cc: 'hdfc_cc_fy2025-26.csv',
};

/** Make sure the synthetic files exist (generating them once if the venv is there). Returns a skip reason, or false when ready (node:test skips on null). */
export function syntheticReady() {
  if (existsSync(join(STATEMENTS, FILES.sbi)) && existsSync(join(SEED_DIR, 'truth.jsonl'))) return false;
  if (!existsSync(PYTHON)) return 'synthetic data missing and no .venv to generate it';
  const r = spawnSync(PYTHON, [join(ROOT, 'evals', 'synthetic', 'generate.py')], { cwd: ROOT, encoding: 'utf8' });
  return r.status === 0 ? false : `generator failed: ${r.stderr}`;
}

export const truth = () => readFileSync(join(SEED_DIR, 'truth.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
export const answers = () => JSON.parse(readFileSync(join(SEED_DIR, 'answers.json'), 'utf8'));

// ── cell rules ──────────────────────────────────────────────────────
const cleanCell = (v) => {
  if (v === null || v === undefined) return null;
  const s = String(v).trim().replace(/\s+/g, ' ');
  return s === '' ? null : s;
};
const cleanRow = (cells) => (cells.every((c) => cleanCell(c) === null) ? [] : cells.map(cleanCell));

/** Minimal RFC 4180 CSV parser (quoted fields, doubled quotes, CRLF). */
export function parseCsv(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

// XLSX: read with the project's own venv (openpyxl), native numbers/dates rendered per the contract.
const XLSX_DUMP = `
import json, sys, datetime
from decimal import Decimal
from openpyxl import load_workbook
ws = load_workbook(sys.argv[1], data_only=True).worksheets[0]
def cell(v):
    if v is None: return None
    if isinstance(v, datetime.datetime): return v.strftime('%Y-%m-%d %H:%M:%S') if v.time() != datetime.time() else v.strftime('%Y-%m-%d')
    if isinstance(v, datetime.date): return v.strftime('%Y-%m-%d')
    if isinstance(v, (int, float)) and not isinstance(v, bool): return format(Decimal(repr(v)).normalize(), 'f')
    return str(v)
print(json.dumps([[cell(c) for c in r] for r in ws.iter_rows(values_only=True)]))
`;

export function readRows(file) {
  const path = /[\\/]/.test(file) ? file : join(STATEMENTS, file);
  if (file.endsWith('.csv')) return parseCsv(readFileSync(path, 'utf8')).map(cleanRow);
  const r = spawnSync(PYTHON, ['-I', '-c', XLSX_DUMP, path], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`xlsx dump failed: ${r.stderr}`);
  return JSON.parse(r.stdout).map(cleanRow);
}

/** Header guess + fingerprint as the worker makes them. */
export function headerGuess(rows) {
  const dateLike = (r) => r.some((c) => c && /\d{1,4}[-/ ]\w{1,3}[-/ ]\d{2,4}/.test(c));
  for (let i = 0; i < Math.min(rows.length - 1, 40); i++) {
    const cells = rows[i].filter((c) => c !== null);
    const text = cells.filter((c) => !/^[\d.,\s-]+$/.test(c));
    if (cells.length >= 3 && text.length > cells.length / 2 && dateLike(rows[i + 1])) return i;
  }
  return null;
}
export function fingerprint(rows, i) {
  const h = rows[i];
  return createHash('sha256').update(h.map((c) => (c ?? '').trim().toLowerCase()).join('|') + '#' + h.length).digest('hex');
}

export function extractResult(file) {
  const rows = readRows(file);
  const hg = headerGuess(rows);
  return { kind: file.split('.').pop(), file_sha256: '', warnings: [],
    sheets: [{ name: file.endsWith('.csv') ? 'csv' : 'Statement', rows, header_guess: hg, fingerprint: fingerprint(rows, hg) }] };
}

// ── profiles an LLM would be expected to produce for the four layouts ────────
const base = { version: 1, debit_column: null, credit_column: null, amount_column: null, multiline_narration: false };
export const PROFILES = {
  a: { ...base, header_line: 5, date_column: 'Date', date_format: '%d/%m/%y', narration_column: 'Narration',
    amount_style: 'debit_credit_columns', debit_column: 'Withdrawal Amt.', credit_column: 'Deposit Amt.',
    balance_column: 'Closing Balance', number_format: 'plain' },
  b: { ...base, header_line: 5, date_column: 'Txn Date', date_format: '%d %b %Y', narration_column: 'Description',
    amount_style: 'debit_credit_columns', debit_column: 'Debit', credit_column: 'Credit', balance_column: 'Balance',
    number_format: 'plain', multiline_narration: true },
  c: { ...base, header_line: 1, date_column: 'Transaction Date', date_format: '%d-%m-%Y %H:%M:%S',
    narration_column: 'Description', amount_style: 'debit_credit_columns', debit_column: 'Debit',
    credit_column: 'Credit', balance_column: 'Balance', number_format: 'indian_commas' },
  cc: { ...base, header_line: 2, date_column: 'Date', date_format: '%d/%m/%Y', narration_column: 'Transaction Details',
    amount_style: 'amount_with_dr_cr_suffix', amount_column: 'Amount (in Rs.)', balance_column: null,
    number_format: 'plain' },
};
export const LAYOUT_OF = { hdfc1: 'a', hdfc2: 'a', sbi: 'b', canara: 'c', cc: 'cc' };

/** Truth rows for one synthetic file, in file order. */
export function truthFor(key, all = truth()) {
  const acct = { hdfc1: 'hdfc', hdfc2: 'hdfc', sbi: 'sbi', canara: 'canara', cc: 'hdfc_cc' }[key];
  const rows = all.filter((t) => t.account === acct);
  if (key === 'hdfc1') return rows.filter((t) => t.when < '2025-11-01');
  if (key === 'hdfc2') return rows.filter((t) => t.when >= '2025-10-01');
  return rows;
}

/** Which hand-written profile fits a header row (what a perfect /infer-layout would return). */
function layoutForHeader(header) {
  const h = header.join('|');
  if (h.includes('Withdrawal Amt.')) return 'a';
  if (h.startsWith('Txn Date')) return 'b';
  if (h.startsWith('Transaction Date')) return 'c';
  if (h.includes('Transaction Details')) return 'cc';
  return null;
}

/**
 * A fake worker: /extract reads the file the pipeline saved (CSV parsed here, XLSX via the venv), /infer-layout
 * returns the hand-written profile for the header. Records calls; failNext makes the next call throw.
 */
export function fakeWorker() {
  const calls = { extract: [], infer: [] };
  return {
    calls,
    failNext: null,
    async health() { return { status: 'ok' }; },
    async extract({ path }) {
      calls.extract.push({ path });
      if (this.failNext) { const e = this.failNext; this.failNext = null; throw e; }
      if (!/\.(csv|xlsx)$/.test(path)) throw new WorkerError('not a test file', 'unsupported_file', 422);
      const r = extractResult(path);
      return { ...r, file_sha256: path.split('/').pop().split('.')[0] };
    },
    async inferLayout({ rows, header_guess, llm }) {
      calls.infer.push({ header_guess, llm, rows: rows.length });
      if (this.failNext) { const e = this.failNext; this.failNext = null; throw e; }
      const key = layoutForHeader(rows[header_guess]);
      return { profile: structuredClone(PROFILES[key]), masked_sample: rows.slice(0, 3),
        llm: { model: 'fake', prompt_tokens: 1, completion_tokens: 1, ms: 1 } };
    },
  };
}

export const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
export const fileBytes = (key) => readFileSync(join(STATEMENTS, FILES[key]));
