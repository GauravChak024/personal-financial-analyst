// Reads amounts and dates from text, exactly. Returns null for anything unclear.

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

/** The date formats a LayoutProfile may name (contract), as regexes with named groups. */
const FORMATS = {
  '%d/%m/%y': /^(?<d>\d{1,2})\/(?<m>\d{1,2})\/(?<y>\d{2})$/,
  '%d/%m/%Y': /^(?<d>\d{1,2})\/(?<m>\d{1,2})\/(?<Y>\d{4})$/,
  '%d %b %Y': /^(?<d>\d{1,2}) (?<b>[A-Za-z]{3}) (?<Y>\d{4})$/,
  '%d-%m-%Y %H:%M:%S': /^(?<d>\d{1,2})-(?<m>\d{1,2})-(?<Y>\d{4}) (?<H>\d{2}):(?<M>\d{2}):(?<S>\d{2})$/,
  '%d-%m-%Y': /^(?<d>\d{1,2})-(?<m>\d{1,2})-(?<Y>\d{4})$/,
  '%Y-%m-%d': /^(?<Y>\d{4})-(?<m>\d{2})-(?<d>\d{2})$/,
  '%Y-%m-%d %H:%M:%S': /^(?<Y>\d{4})-(?<m>\d{2})-(?<d>\d{2}) (?<H>\d{2}):(?<M>\d{2}):(?<S>\d{2})$/,
  '%d-%b-%Y': /^(?<d>\d{1,2})-(?<b>[A-Za-z]{3})-(?<Y>\d{4})$/,   // 01-Apr-2025 (common on Indian exports)
  '%d-%b-%y': /^(?<d>\d{1,2})-(?<b>[A-Za-z]{3})-(?<y>\d{2})$/,
  '%d %b %y': /^(?<d>\d{1,2}) (?<b>[A-Za-z]{3}) (?<y>\d{2})$/,
};
export const DATE_FORMATS = Object.keys(FORMATS);
const NATIVE = [FORMATS['%Y-%m-%d %H:%M:%S'], FORMATS['%Y-%m-%d']];   // native Excel dates, whatever the profile says

const pad = (n) => String(n).padStart(2, '0');

/** "01/04/25" with "%d/%m/%y" → { date: "2025-04-01", time: null }; null if it doesn't parse or isn't a real date. */
export function parseDate(cell, format) {
  if (typeof cell !== 'string') return null;
  const s = cell.trim();
  const re = FORMATS[format];
  const m = (re && s.match(re)) ?? NATIVE.map((r) => s.match(r)).find(Boolean);
  if (!m) return null;
  const g = m.groups;
  const year = g.Y ? Number(g.Y) : (Number(g.y) < 69 ? 2000 : 1900) + Number(g.y);   // Python's %y pivot
  const month = g.b ? MONTHS[g.b.toLowerCase()] : Number(g.m);
  const day = Number(g.d);
  if (!month || month > 12 || day < 1 || day > daysIn(year, month)) return null;
  if (g.H && (Number(g.H) > 23 || Number(g.M) > 59 || Number(g.S) > 59)) return null;
  return { date: `${year}-${pad(month)}-${pad(day)}`, time: g.H ? `${g.H}:${g.M}:${g.S}` : null };
}

function daysIn(y, m) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/**
 * "1,23,456.50 Dr" → { paise, suffix }. Handles ₹, Rs., signs, (parentheses) and Dr/Cr. Digits spaced out by a PDF
 * ("1 2 8") are joined, but "100 200" stays unreadable: it could be two numbers.
 */
export function parseMoney(cell) {
  if (typeof cell !== 'string') return null;
  let s = unspace(cell.trim()).replace(/^(₹|rs\.?|inr)\s*/i, '');
  let suffix = null;
  const sfx = s.match(/\s*(dr|cr)\.?$/i);
  if (sfx) { suffix = sfx[1].toUpperCase(); s = s.slice(0, sfx.index).trim(); }
  let negative = false;
  if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1).trim(); }
  if (s.startsWith('-')) { negative = !negative; s = s.slice(1).trim(); }
  else if (s.endsWith('-')) { negative = !negative; s = s.slice(0, -1).trim(); }
  else if (s.startsWith('+')) s = s.slice(1).trim();
  if (!/^\d{1,3}(,\d{2,3})*(\.\d+)?$|^\d+(\.\d+)?$/.test(s)) return null;
  const [whole, frac = ''] = s.replace(/,/g, '').split('.');
  if (frac.length > 2 && !/^0+$/.test(frac.slice(2))) return null;
  const paise = Number(whole) * 100 + Number((frac + '00').slice(0, 2));
  if (!Number.isSafeInteger(paise)) return null;
  return { paise: negative ? -paise : paise, suffix };
}

/** "1 2 8 Dr." → "128 Dr.": join single-character pieces of a letter-spaced number (suffix kept). */
export function unspace(text) {
  const m = text.match(/^(.*?)(\s*\(?(?:dr|cr)\.?\)?)?$/i);
  const body = m[1];
  const pieces = body.split(/\s+/);
  if (pieces.length > 1 && pieces.every((p) => /^[\d.,]$/.test(p))) return pieces.join('') + (m[2] ?? '');
  return text;
}

/** True when a cell has no content. */
export const isBlank = (cell) => cell === null || cell === undefined || (typeof cell === 'string' && cell.trim() === '');
