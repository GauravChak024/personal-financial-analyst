// Categories in two levels, group and category. The few the code depends on can be renamed but not removed.
import { ValidationError } from '../lib/errors.js';
import { tx } from '../db/index.js';

export const KINDS = ['expense', 'income', 'investment', 'transfer', 'other'];

/** Does a category of this kind fit the money's direction? Money out can't be income, money in can't be spending. */
export function fitsDirection(kind, amountPaise) {
  if (!kind) return true;
  return amountPaise < 0 ? kind !== 'income' && kind !== 'transfer' : kind !== 'expense' && kind !== 'transfer';
}
const now = () => new Date().toISOString();

export function createCategoriesRepo(db) {
  const get = (id) => db.prepare('SELECT * FROM categories WHERE id = ?').get(id) ?? null;
  const children = (id) => db.prepare('SELECT COUNT(*) AS n FROM categories WHERE parent_id = ?').get(id).n;
  const unique = (fn) => {
    try { return fn(); } catch (e) {
      if (/UNIQUE/.test(e.message)) throw new ValidationError('name: already used');
      throw e;
    }
  };

  function validate(input, { partial = false, id = null } = {}) {
    const out = {};
    if (input.name !== undefined) {
      if (typeof input.name !== 'string' || !input.name.trim() || input.name.trim().length > 60) {
        throw new ValidationError('name: a non-empty string up to 60 chars');
      }
      out.name = input.name.trim().replace(/\s+/g, ' ');
    }
    if (input.description !== undefined) {
      if (input.description !== null && (typeof input.description !== 'string' || input.description.length > 200)) {
        throw new ValidationError('description: text up to 200 chars');
      }
      out.description = input.description?.trim() || null;
    }
    if (input.kind !== undefined) {
      if (!KINDS.includes(input.kind)) throw new ValidationError(`kind: one of ${KINDS.join(', ')}`);
      out.kind = input.kind;
    }
    if (input.parent_id !== undefined) {
      const pid = input.parent_id === null || input.parent_id === '' ? null : Number(input.parent_id);
      if (pid !== null) {
        const p = get(pid);
        if (!p) throw new ValidationError('parent_id: unknown category');
        if (p.parent_id !== null) throw new ValidationError('parent_id: categories nest one level only (pick a group)');
        if (pid === id) throw new ValidationError('parent_id: a category can\'t be its own group');
        if (id !== null && children(id)) throw new ValidationError('parent_id: this is a group with categories in it');
      }
      out.parent_id = pid;
    }
    if (!partial && !out.name) throw new ValidationError('name: required');
    return out;
  }

  const usage = (id) => ({
    transactions: db.prepare('SELECT COUNT(*) AS n FROM transactions WHERE category_id = ?').get(id).n,
    rules: db.prepare('SELECT COUNT(*) AS n FROM rules WHERE category_id = ?').get(id).n,
    labels: db.prepare('SELECT COUNT(*) AS n FROM labels WHERE category_id = ?').get(id).n,
    children: children(id),
  });

  function merge(fromId, intoId) {
    const from = get(fromId), into = get(intoId);
    if (!from || !into) throw new ValidationError('unknown category');
    if (fromId === intoId) throw new ValidationError('into_id: pick a different category');
    if (from.system_key) throw new ValidationError(`"${from.name}" is a system category: rename it instead`);
    if (children(fromId) && into.parent_id !== null) throw new ValidationError('a group can only be merged into another group');
    if (!children(fromId) && children(intoId)) throw new ValidationError('into_id: pick a category, not a group');
    tx(db, () => {
      db.prepare('UPDATE transactions SET category_id = ? WHERE category_id = ?').run(intoId, fromId);
      db.prepare('UPDATE rules SET category_id = ?, updated_at = ? WHERE category_id = ?').run(intoId, now(), fromId);
      db.prepare('UPDATE labels SET category_id = ? WHERE category_id = ?').run(intoId, fromId);
      db.prepare('UPDATE categories SET parent_id = ? WHERE parent_id = ?').run(intoId, fromId);
      db.prepare('DELETE FROM categories WHERE id = ?').run(fromId);
    });
    return get(intoId);
  }

  return {
    get,
    bySystemKey: (key) => db.prepare('SELECT * FROM categories WHERE system_key = ?').get(key) ?? null,
    isGroup: (id) => children(id) > 0,
    /** Every category with its group name and how many transactions use it, groups first then by name. */
    list: () => db.prepare(`SELECT c.*, p.name AS parent_name,
        (SELECT COUNT(*) FROM categories k WHERE k.parent_id = c.id) AS child_count,
        (SELECT COUNT(*) FROM transactions t WHERE t.category_id = c.id) AS txn_count,
        (SELECT COUNT(*) FROM rules r WHERE r.category_id = c.id) AS rule_count
      FROM categories c LEFT JOIN categories p ON p.id = c.parent_id
      ORDER BY COALESCE(p.name, c.name) COLLATE NOCASE, c.parent_id IS NOT NULL, c.name COLLATE NOCASE`).all(),
    /** What the worker may answer: every category except groups and the two transfer categories (stage 0's job). */
    forWorker: () => db.prepare(`SELECT c.id, c.name, c.description, c.kind FROM categories c
      WHERE NOT EXISTS (SELECT 1 FROM categories k WHERE k.parent_id = c.id)
        AND COALESCE(c.system_key, '') NOT IN ('transfer', 'card_bill') ORDER BY c.id`).all(),
    create(input) {
      const v = validate(input);
      const parentKind = v.parent_id ? get(v.parent_id).kind : null;
      return unique(() => get(Number(db.prepare(
        'INSERT INTO categories (name, parent_id, kind, description, created_at) VALUES (?,?,?,?,?)')
        .run(v.name, v.parent_id ?? null, v.kind ?? parentKind ?? 'expense', v.description ?? null, now()).lastInsertRowid)));
    },
    update(id, input) {
      const row = get(id);
      if (!row) return null;
      const v = { ...row, ...validate(input, { partial: true, id }) };
      unique(() => db.prepare('UPDATE categories SET name = ?, parent_id = ?, kind = ?, description = ? WHERE id = ?')
        .run(v.name, v.parent_id, v.kind, v.description, id));
      return get(id);
    },
    merge,
    /** Delete an unused category, or move everything to moveTo first. */
    remove(id, moveTo = null) {
      const row = get(id);
      if (!row) return false;
      if (row.system_key) throw new ValidationError(`"${row.name}" is a system category and can't be deleted`);
      if (moveTo) { merge(id, moveTo); return true; }
      const u = usage(id);
      if (u.transactions || u.rules || u.labels || u.children) {
        throw new ValidationError(`in use (${u.transactions} transactions, ${u.rules} rules, ${u.children} categories): ` +
          'choose a category to move them to');
      }
      db.prepare('DELETE FROM categories WHERE id = ?').run(id);
      return true;
    },
  };
}
