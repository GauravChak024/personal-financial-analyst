// What all calculator tools share: how figures are shown, how a period is read, and what happens without a rate.
import { ToolError } from '../lib/errors.js';
import { formatInr } from '../lib/money.js';

const NO_RATE = 'No rate was given, so the result compares a few; they are examples, not forecasts.';
export const NOT_A_PROMISE = 'Returns are assumed, not promised: markets move, and costs and tax on gains are not included.';

/** Rupees → "₹23,23,391" (whole rupees: paise mean nothing in a projection). */
export function inr(x) {
  const r = Math.round(x);
  if (!Number.isSafeInteger(r * 100)) throw new ToolError('the result is too large to be meaningful: check the amounts and the rate');
  return formatInr(r * 100).replace(/\.00$/, '');
}
export const pct = (x) => `${Math.round(x * 100) / 100}%`;
export const need = (ok, message) => { if (!ok) throw new ToolError(message); };

/** 188 → "15 years 8 months". */
export function duration(months) {
  const y = Math.floor(months / 12), m = months % 12;
  const part = (n, unit) => (n ? `${n} ${unit}${n === 1 ? '' : 's'}` : '');
  return [part(y, 'year'), part(m, 'month')].filter(Boolean).join(' ') || '0 months';
}

/** years and/or months → whole months, or undefined when neither is given. */
export function termOf({ years, months }) {
  if (years === undefined && months === undefined) return undefined;
  const total = Math.round((years ?? 0) * 12) + (months ?? 0);
  need(total >= 1 && total <= 720, 'the period must be between 1 month and 60 years');
  return total;
}

/** One rate → its result; no rate → the same result at each example rate, under `rows`. */
export function atRates(given, examples, label, one) {
  if (given !== undefined) return { [label]: pct(given), ...one(given, true) };
  return { rows: examples.map((r) => ({ [label]: pct(r), ...one(r, false) })), rate_note: NO_RATE };
}
export const yearly = (rows) => ({ rows, visible: 40 });
