// The user's rules: pattern to category, lowest priority number first. Patterns are plain text, never regular expressions.
import { ValidationError } from '../lib/errors.js';

const TEXT_FIELDS = ['narration_contains', 'counterparty', 'upi_handle', 'channel'];
const norm = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();

/** Clean and check rule input; returns only the fields given (partial) or a complete rule. */
export function validateRule(input, { partial = false } = {}) {
  const out = {};
  for (const k of TEXT_FIELDS) {
    if (input[k] === undefined) continue;
    if (input[k] === null || input[k] === '') { out[k] = null; continue; }
    if (typeof input[k] !== 'string' || input[k].trim().length > 120) throw new ValidationError(`${k}: text up to 120 chars`);
    out[k] = input[k].trim().replace(/\s+/g, ' ') || null;
    if (out[k] && k === 'narration_contains' && out[k].length < 3) throw new ValidationError('narration_contains: at least 3 characters');
  }
  if (input.channel) out.channel = out.channel.toUpperCase();
  for (const k of ['category_id', 'account_id', 'priority', 'min_amount_paise', 'max_amount_paise']) {
    if (input[k] === undefined) continue;
    if (input[k] === null || input[k] === '') { out[k] = null; continue; }
    const n = Number(input[k]);
    if (!Number.isSafeInteger(n) || (k !== 'priority' && n < 0) || (k.endsWith('_id') && n < 1)) {
      throw new ValidationError(`${k}: ${k === 'priority' ? 'an integer' : 'a non-negative integer'}`);
    }
    out[k] = n;
  }
  if (input.direction !== undefined) {
    if (![null, '', 'debit', 'credit'].includes(input.direction)) throw new ValidationError('direction: debit, credit or empty');
    out.direction = input.direction || null;
  }
  if (input.enabled !== undefined) out.enabled = input.enabled ? 1 : 0;
  if (out.min_amount_paise != null && out.max_amount_paise != null && out.min_amount_paise > out.max_amount_paise) {
    throw new ValidationError('min_amount_paise: must not exceed max_amount_paise');
  }
  if (!partial) {
    if (!out.category_id) throw new ValidationError('category_id: required');
    if (!hasCondition(out)) throw new ValidationError('a rule needs at least one condition');
  }
  return out;
}

const hasCondition = (r) => [...TEXT_FIELDS, 'account_id', 'direction', 'min_amount_paise', 'max_amount_paise']
  .some((k) => r[k] !== null && r[k] !== undefined);

/** Rule rows → matchers in evaluation order (enabled only). */
export function compileRules(rows) {
  return rows
    .filter((r) => r.enabled !== 0)
    .sort((a, b) => a.priority - b.priority || a.id - b.id)
    .map((r) => {
      const want = { narr: r.narration_contains && norm(r.narration_contains), cp: r.counterparty && norm(r.counterparty),
        vpa: r.upi_handle && norm(r.upi_handle), ch: r.channel && norm(r.channel) };
      const test = (t) => {
        const abs = Math.abs(t.amount_paise);
        if (want.narr && !norm(t.narration).includes(want.narr)) return false;
        if (want.cp && norm(t.counterparty) !== want.cp) return false;
        if (want.vpa && norm(t.upi_handle) !== want.vpa) return false;
        if (want.ch && norm(t.channel) !== want.ch) return false;
        if (r.account_id && t.account_id !== r.account_id) return false;
        if (r.direction === 'debit' && t.amount_paise >= 0) return false;
        if (r.direction === 'credit' && t.amount_paise <= 0) return false;
        if (r.min_amount_paise !== null && r.min_amount_paise !== undefined && abs < r.min_amount_paise) return false;
        if (r.max_amount_paise !== null && r.max_amount_paise !== undefined && abs > r.max_amount_paise) return false;
        return true;
      };
      return { id: r.id, category_id: r.category_id, test, describe: describeRule(r) };
    });
}

/** The first rule that matches, or null. */
export function firstMatch(compiled, t) {
  return compiled.find((r) => r.test(t)) ?? null;
}

/** Human-readable conditions, for reasons and the UI ("counterparty = SWIGGY, debit"). */
export function describeRule(r) {
  const parts = [];
  if (r.narration_contains) parts.push(`narration contains "${r.narration_contains}"`);
  if (r.counterparty) parts.push(`counterparty = ${r.counterparty}`);
  if (r.upi_handle) parts.push(`UPI ${r.upi_handle}`);
  if (r.channel) parts.push(`channel ${r.channel}`);
  if (r.account_id) parts.push(`account #${r.account_id}`);
  if (r.direction) parts.push(r.direction);
  if (r.min_amount_paise != null) parts.push(`≥ ₹${r.min_amount_paise / 100}`);
  if (r.max_amount_paise != null) parts.push(`≤ ₹${r.max_amount_paise / 100}`);
  return parts.join(', ');
}
