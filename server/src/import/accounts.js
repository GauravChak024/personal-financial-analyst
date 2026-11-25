// The user's accounts. One with transactions can't be deleted.
import { ValidationError } from '../lib/errors.js';

const ACCOUNT_TYPES = ['savings', 'current', 'credit_card'];
const now = () => new Date().toISOString();

function validate(input, { partial = false } = {}) {
  const out = {};
  for (const [k, max] of [['bank', 40], ['nickname', 60]]) {
    if (input[k] === undefined) continue;
    if (typeof input[k] !== 'string' || !input[k].trim() || input[k].length > max) {
      throw new ValidationError(`${k}: a non-empty string up to ${max} chars`);
    }
    out[k] = input[k].trim();
  }
  if (input.type !== undefined) {
    if (!ACCOUNT_TYPES.includes(input.type)) throw new ValidationError(`type: one of ${ACCOUNT_TYPES.join(', ')}`);
    out.type = input.type;
  }
  if (input.last4 !== undefined) {
    const v = input.last4 === null ? '' : String(input.last4).trim();
    if (v && !/^\d{4}$/.test(v)) throw new ValidationError('last4: exactly 4 digits, or empty');
    out.last4 = v || null;
  }
  if (!partial) for (const k of ['bank', 'type', 'nickname']) if (!out[k]) throw new ValidationError(`${k}: required`);
  return out;
}

export function createAccountsRepo(db) {
  const get = (id) => db.prepare('SELECT * FROM accounts WHERE id = ?').get(id) ?? null;
  const unique = (fn) => {
    try { return fn(); } catch (e) {
      if (/UNIQUE/.test(e.message)) throw new ValidationError('nickname: already used');
      throw e;
    }
  };
  return {
    get,
    all: () => db.prepare('SELECT * FROM accounts ORDER BY id').all(),
    /** For the page: each account with its transaction count, date range and latest balance. */
    list: () => db.prepare(`SELECT a.*,
        (SELECT COUNT(*) FROM transactions t WHERE t.account_id = a.id) AS txn_count,
        (SELECT MIN(date) FROM transactions t WHERE t.account_id = a.id) AS first_date,
        (SELECT MAX(date) FROM transactions t WHERE t.account_id = a.id) AS last_date,
        (SELECT balance_paise FROM transactions t WHERE t.account_id = a.id AND balance_paise IS NOT NULL
           ORDER BY date DESC, COALESCE(time, '') DESC, id DESC LIMIT 1) AS last_balance_paise
      FROM accounts a ORDER BY a.id`).all(),
    create(input) {
      const v = validate(input);
      const t = now();
      return unique(() => get(Number(db.prepare(
        'INSERT INTO accounts (bank, type, nickname, last4, created_at, updated_at) VALUES (?,?,?,?,?,?)')
        .run(v.bank, v.type, v.nickname, v.last4 ?? null, t, t).lastInsertRowid)));
    },
    update(id, input) {
      const row = get(id);
      if (!row) return null;
      const v = { ...row, ...validate(input, { partial: true }) };
      if (v.type !== row.type && db.prepare('SELECT 1 FROM imports WHERE account_id = ? LIMIT 1').get(id)) {
        throw new ValidationError('type: can\'t change once statements are imported');
      }
      unique(() => db.prepare('UPDATE accounts SET bank=?, type=?, nickname=?, last4=?, updated_at=? WHERE id=?')
        .run(v.bank, v.type, v.nickname, v.last4, now(), id));
      return get(id);
    },
    remove(id) {
      if (!get(id)) return false;
      if (db.prepare('SELECT 1 FROM imports WHERE account_id = ? LIMIT 1').get(id)) {
        throw new ValidationError('this account has imports: it can\'t be deleted');
      }
      db.prepare('DELETE FROM accounts WHERE id = ?').run(id);
      return true;
    },
  };
}
