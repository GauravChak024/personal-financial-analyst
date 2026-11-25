// Recognises files and rows seen before. Two identical rows in one file both count; the same row in two files counts once.
import { sha256 } from '../lib/hash.js';

export const fileHash = (bytes) => sha256(bytes);

/** Whitespace-free, upper-case: the same row wrapped differently in two exports hashes the same. */
const normaliseNarration = (s) => String(s ?? '').toUpperCase().replace(/\s+/g, '');

/** One hash per transaction, in order. txns: [{ date, amount_paise, balance_paise, narration }]. */
export function txnHashes(accountId, txns) {
  const seen = new Map();
  return txns.map((t) => {
    const key = [accountId, t.date, t.amount_paise, t.balance_paise ?? '', normaliseNarration(t.narration)].join('|');
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    return sha256(`${key}|${n}`);
  });
}
