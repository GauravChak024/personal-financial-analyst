// Finds money moved between the user's own accounts, so it isn't counted as spending.

const MAX_DAYS = 3;
const CARD_BILL_BANK_SIDE = /\b(CC|CREDIT ?CARD)\b.*\b(AUTOPAY|PAYMENT|PAY|BILL|SI)\b|\bCC\s*\d*X{4,}\d{4}\b|\bBBPS\b.*\bCARD\b/i;
const CARD_BILL_CARD_SIDE = /\bPAYMENT RECEIVED\b|\bAUTOPAY\b|\bTHANK YOU\b|\bBBPS\b|\bPAYMENT\b.*\bCREDIT(ED)?\b/i;
const SELF = /\bSELF\b|\bOWN A\/?C\b/i;

const days = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;
const digitRuns = (s) => new Set((String(s ?? '').match(/\d{6,}/g) ?? []).map((d) => d.replace(/^0+/, '')));

export function isCardBillPayment(t, account) {
  if (account.type === 'credit_card') return t.amount_paise > 0 && CARD_BILL_CARD_SIDE.test(t.narration);
  return t.amount_paise < 0 && CARD_BILL_BANK_SIDE.test(t.narration);
}

/** Does the narration name one of the other own accounts by its masked number (XXXX1906)? */
function mentionsOwnAccount(narration, accounts, selfId) {
  return accounts.some((a) => a.id !== selfId && a.last4 && new RegExp(`[X*]{2,}${a.last4}\\b`, 'i').test(narration));
}

function sharedRef(a, b) {
  const ra = digitRuns(`${a.narration} ${a.ref ?? ''}`), rb = digitRuns(`${b.narration} ${b.ref ?? ''}`);
  for (const x of ra) for (const y of rb) if (x.length >= 6 && y.length >= 6 && (x.endsWith(y) || y.endsWith(x))) return true;
  return false;
}

/** → { pairs: [[debitId, creditId]], singles: [id] }, singles being transfers whose other side isn't imported yet */
export function planTransfers(rows, accounts) {
  const acct = new Map(accounts.map((a) => [a.id, a]));
  const signal = (t) => SELF.test(t.narration) || mentionsOwnAccount(t.narration, accounts, t.account_id)
    || isCardBillPayment(t, acct.get(t.account_id));

  const credits = new Map();   // amount → credit rows
  for (const t of rows) if (t.amount_paise > 0) credits.set(t.amount_paise, [...(credits.get(t.amount_paise) ?? []), t]);

  const options = [];
  for (const d of rows) {
    if (d.amount_paise >= 0) continue;
    const from = acct.get(d.account_id);
    if (!from || from.type === 'credit_card') continue;   // money leaves a bank account
    for (const c of credits.get(-d.amount_paise) ?? []) {
      if (c.account_id === d.account_id || days(d.date, c.date) > MAX_DAYS) continue;
      const ref = sharedRef(d, c);
      if (!ref && !signal(d) && !signal(c)) continue;
      options.push({ d, c, score: (ref ? 2 : 0) + (signal(d) && signal(c) ? 1 : 0), gap: days(d.date, c.date) });
    }
  }
  options.sort((x, y) => y.score - x.score || x.gap - y.gap || x.d.id - y.d.id);

  const used = new Set(), pairs = [];
  for (const { d, c } of options) {
    if (used.has(d.id) || used.has(c.id)) continue;
    used.add(d.id); used.add(c.id);
    pairs.push([d.id, c.id]);
  }
  const singles = rows.filter((t) => !used.has(t.id) && acct.get(t.account_id) && signal(t)).map((t) => t.id);
  return { pairs, singles };
}
