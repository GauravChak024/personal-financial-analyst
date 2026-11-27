// Is the counterparty the user? Banks cut names short ("RAHUL SH", "R SHARMA"), so each word only has to start the
// same. The narration isn't checked: salary credits carry the user's name too.

const HONORIFICS = new Set(['MR', 'MRS', 'MS', 'MISS', 'DR', 'SHRI', 'SMT', 'KUMARI']);
const MAX_NAMES = 5;

const words = (s) => String(s ?? '').toUpperCase().replace(/[^A-Z ]+/g, ' ').split(/\s+/).filter((w) => w && !HONORIFICS.has(w));

/** Your names → (txn) => boolean. With no names it never matches. */
export function ownerMatcher(names) {
  const owners = names.map(words).filter((w) => w.length >= 2);
  return (t) => {
    const cp = words(t.counterparty);
    if (cp.length < 2) return false;
    return owners.some((o) => cp.length <= o.length && cp.every((w, i) => o[i].startsWith(w)) && cp.some((w, i) => w === o[i]));
  };
}

/** Request body → a clean list of names (first and last name each); throws a message for the field. */
export function validateOwnerNames(input) {
  if (!Array.isArray(input) || input.length > MAX_NAMES) return { error: `names: a list of up to ${MAX_NAMES} names` };
  const names = [...new Set(input.map((n) => (typeof n === 'string' ? n.trim().replace(/\s+/g, ' ') : '')).filter(Boolean))];
  const bad = names.find((n) => n.length > 60 || words(n).length < 2);
  if (bad !== undefined) return { error: `names: "${bad.slice(0, 60)}" needs a first and last name (letters only count)` };
  return { names };
}
