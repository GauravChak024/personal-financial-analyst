// Names the model uses (categories, accounts, dates) to ids. An unknown name lists what exists, so the model can retry.
import { isDay } from '../../lib/dates.js';
import { ToolError } from '../../lib/errors.js';
/** Category or group names → { ids, includeNull } (a group brings all its categories; Uncategorised also matches rows with no category). */
export function resolveCategories(db, names) {
  const all = db.prepare('SELECT id, name, parent_id, system_key FROM categories').all();
  const byName = new Map(all.map((c) => [c.name.toLowerCase(), c]));
  const ids = new Set();
  let includeNull = false;
  for (const raw of names) {
    const c = byName.get(raw.trim().toLowerCase());
    if (!c) {
      const groups = all.filter((g) => !g.parent_id).map((g) => g.name).join(', ');
      throw new ToolError(`unknown category "${raw}". Groups: ${groups}. Call list_categories for every category name.`);
    }
    ids.add(c.id);
    for (const child of all.filter((k) => k.parent_id === c.id)) ids.add(child.id);
    if (c.system_key === 'uncategorised') includeNull = true;
  }
  return { ids: [...ids], includeNull };
}

/** Account nicknames, bank names or last 4 digits → account IDs. */
export function resolveAccounts(db, names) {
  const all = db.prepare('SELECT id, bank, nickname, last4 FROM accounts').all();
  const ids = new Set();
  for (const raw of names) {
    const q = raw.trim().toLowerCase().replace(/^x+/, '');
    const hit = all.filter((a) => a.nickname.toLowerCase() === q || a.bank.toLowerCase() === q || a.last4 === q);
    if (!hit.length) {
      throw new ToolError(`unknown account "${raw}". Accounts: ${all.map((a) => `${a.nickname} (${a.bank}${a.last4 ? ` …${a.last4}` : ''})`).join(', ')}`);
    }
    for (const a of hit) ids.add(a.id);
  }
  return [...ids];
}

/** Check from/to and fill the missing ends with the data's first/last date. */
export function dateRange(db, from, to) {
  for (const [k, v] of [['from', from], ['to', to]]) if (v && !isDay(v)) throw new ToolError(`${k}: ${v} is not a real date`);
  if (from && to && from > to) throw new ToolError(`from (${from}) is after to (${to})`);
  const data = db.prepare('SELECT MIN(date) AS lo, MAX(date) AS hi FROM transactions').get();
  return { from: from ?? data.lo, to: to ?? data.hi };
}
