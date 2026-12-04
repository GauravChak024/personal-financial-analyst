// Checks the details sent with a document.
import { checkTaxYear, isDay } from '../lib/dates.js';
import { ValidationError } from '../lib/errors.js';
import { COLLECTIONS, DOC_TYPES } from './documents-repo.js';

export function collectionOf(v, allowed = COLLECTIONS) {
  if (!allowed.includes(v)) throw new ValidationError(`collection: one of ${allowed.join(', ')}`);
  return v;
}

export function docTypeOf(v) {
  if (!DOC_TYPES.includes(v)) throw new ValidationError(`doc_type: one of ${DOC_TYPES.join(', ')}`);
  return v;
}

/** A tax year like 2025-26 (the second half follows the first), or null when empty. */
export function optionalTaxYear(v) {
  if (v === undefined || v === null || v === '') return null;
  return checkTaxYear(v, 'tax_year');
}

/** The optional valid_from / valid_until of a document, in order; empty = no limit. */
export function validityDatesOf({ valid_from: from, valid_until: until } = {}) {
  const day = (name, v) => {
    if (v === undefined || v === null || v === '') return null;
    if (!isDay(v)) throw new ValidationError(`${name}: a date as YYYY-MM-DD`);
    return String(v);
  };
  const out = { valid_from: day('valid_from', from), valid_until: day('valid_until', until) };
  if (out.valid_from && out.valid_until && out.valid_from > out.valid_until) throw new ValidationError('valid_until: must not be before valid_from');
  return out;
}

export function titleOf(v, fallback) {
  const t = String(v ?? '').replace(/\s+/g, ' ').trim() || String(fallback ?? '').trim();
  if (!t) throw new ValidationError('title: required');
  return t.slice(0, 200);
}

/** A boolean from JSON or a form field ("true", "1", "on"). */
export const flagOf = (v) => v === true || v === 1 || ['true', '1', 'on', 'yes'].includes(String(v ?? '').toLowerCase());
