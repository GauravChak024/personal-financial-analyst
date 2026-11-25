// Turns a sheet into transactions using its layout: which column is which, and how dates and amounts are written.
import { DATE_FORMATS, isBlank, parseDate, parseMoney } from './values.js';

const AMOUNT_STYLES = ['debit_credit_columns', 'signed_amount', 'amount_with_dr_cr_suffix'];
const NUMBER_FORMATS = ['plain', 'indian_commas'];
const MAX_NARRATION = 1000;

export class ProfileError extends Error {
  code = 'invalid_profile';
}

const norm = (cell) => (typeof cell === 'string' ? cell.trim().replace(/\s+/g, ' ') : '');

/** Check a profile against the sheet; returns column indexes by role. Throws ProfileError listing every problem. */
function resolveColumns(profile, rows) {
  const problems = [];
  if (!profile || typeof profile !== 'object') throw new ProfileError('profile: not an object');
  if (profile.version !== 1) problems.push('version: must be 1');
  const hl = profile.header_line;
  if (!Number.isInteger(hl) || hl < 1 || hl > rows.length) problems.push(`header_line: 1–${rows.length}`);
  if (!DATE_FORMATS.includes(profile.date_format)) problems.push(`date_format: one of ${DATE_FORMATS.join(', ')}`);
  if (!AMOUNT_STYLES.includes(profile.amount_style)) problems.push(`amount_style: one of ${AMOUNT_STYLES.join(', ')}`);
  if (!NUMBER_FORMATS.includes(profile.number_format)) problems.push(`number_format: one of ${NUMBER_FORMATS.join(', ')}`);
  if (typeof profile.multiline_narration !== 'boolean') problems.push('multiline_narration: true or false');
  if (problems.length) throw new ProfileError(problems.join('; '));

  const header = (rows[hl - 1] ?? []).map(norm);
  const col = (key, required) => {
    const name = profile[key];
    if (name === null || name === undefined) {
      if (required) problems.push(`${key}: required`);
      return null;
    }
    const i = header.indexOf(norm(name));
    if (i < 0) problems.push(`${key}: "${name}" is not in the header row`);
    return i < 0 ? null : i;
  };
  const dc = profile.amount_style === 'debit_credit_columns';
  const cols = {
    date: col('date_column', true),
    narration: col('narration_column', true),
    debit: col('debit_column', dc),
    credit: col('credit_column', dc),
    amount: col('amount_column', !dc),
    balance: col('balance_column', false),
  };
  if (problems.length) throw new ProfileError(problems.join('; '));
  return cols;
}

const COLUMN_KEYS = ['date_column', 'narration_column', 'debit_column', 'credit_column', 'amount_column', 'balance_column'];

/** The same layout can start on another line: one more address line above the table moves the header down. */
export function moveHeader(rows, profile) {
  const names = COLUMN_KEYS.map((k) => profile[k]).filter(Boolean).map(norm);
  const isHeader = (row) => { const cells = (row ?? []).map(norm); return names.every((n) => cells.includes(n)); };
  if (isHeader(rows[profile.header_line - 1])) return profile;
  const at = rows.findIndex(isHeader);
  return at < 0 ? profile : { ...profile, header_line: at + 1 };
}

/** → { txns, opening, skipped, errors, blank } */
export function applyProfile(rows, profile, { rowPages = null } = {}) {
  const cols = resolveColumns(profile, rows);
  const cell = (row, i) => (i === null ? null : row[i] ?? null);
  const out = { txns: [], opening: null, skipped: [], errors: [], blank: 0, continuation: 0 };
  let last = null;   // the previous row, if it was a transaction (continuation rows attach to it)

  for (let i = profile.header_line; i < rows.length; i++) {
    const row = rows[i] ?? [];
    const line = i + 1;
    const page = rowPages?.[i] ?? null;
    if (row.every(isBlank)) { out.blank++; continue; }

    const when = parseDate(cell(row, cols.date), profile.date_format);
    if (!when) {
      const valueCells = [cols.date, cols.debit, cols.credit, cols.amount, cols.balance].map((c) => cell(row, c));
      const narr = norm(cell(row, cols.narration));
      if (profile.multiline_narration && last && narr && valueCells.every(isBlank)) {
        last.narration = (last.narration + narr).slice(0, MAX_NARRATION);   // fixed-width wrap: no space added
        out.continuation++;
      } else {
        out.skipped.push({ line, page, cells: row });
        last = null;
      }
      continue;
    }

    const amount = readAmount(row, cols, profile.amount_style, cell);
    const balance = readBalance(cell(row, cols.balance));
    last = null;
    if (amount.error === 'no_amount' && balance !== null && balance !== undefined) {
      // A dated row with only a balance: opening balance / brought forward. Anchors the reconciliation.
      if (!out.txns.length && !out.opening) out.opening = { line, page, date: when.date, balance_paise: balance };
      else out.skipped.push({ line, page, cells: row });
      continue;
    }
    if (amount.error || balance === undefined) {
      out.errors.push({ line, page, reason: amount.error ?? 'balance is not a number', cells: row });
      continue;
    }
    last = { line, page, date: when.date, time: when.time, amount_paise: amount.paise, balance_paise: balance,
      narration: norm(cell(row, cols.narration)).slice(0, MAX_NARRATION) };
    out.txns.push(last);
  }
  return out;
}

/** → { paise } (signed: negative = money out) or { error }. */
function readAmount(row, cols, style, cell) {
  if (style === 'debit_credit_columns') {
    const dRaw = cell(row, cols.debit), cRaw = cell(row, cols.credit);
    const d = isBlank(dRaw) ? null : parseMoney(dRaw);
    const c = isBlank(cRaw) ? null : parseMoney(cRaw);
    if ((!isBlank(dRaw) && !d) || (!isBlank(cRaw) && !c)) return { error: 'amount is not a number' };
    const dv = d ? Math.abs(d.paise) : 0, cv = c ? Math.abs(c.paise) : 0;
    if (!d && !c) return { error: 'no_amount' };
    if (dv && cv) return { error: 'both debit and credit are filled' };
    return { paise: dv ? -dv : cv };
  }
  const raw = cell(row, cols.amount);
  if (isBlank(raw)) return { error: 'no_amount' };
  const m = parseMoney(raw);
  if (!m) return { error: 'amount is not a number' };
  if (style === 'amount_with_dr_cr_suffix') {
    if (!m.suffix) return { error: 'amount has no Dr/Cr suffix' };
    return { paise: m.suffix === 'DR' ? -Math.abs(m.paise) : Math.abs(m.paise) };
  }
  if (m.suffix) return { paise: m.suffix === 'DR' ? -Math.abs(m.paise) : Math.abs(m.paise) };
  return { paise: m.paise };
}

/** → paise, null (no balance column / blank cell) or undefined (present but unreadable). A "Dr" balance is negative. */
function readBalance(raw) {
  if (isBlank(raw)) return null;
  const m = parseMoney(raw);
  if (!m) return undefined;
  return m.suffix === 'DR' ? -Math.abs(m.paise) : m.paise;
}
