// Spots text that looks like the user's own data, before it is written to a file that goes into git.
const PATTERNS = [
  [/(₹|\brs\.?|\binr)\s*\d/i, 'an amount'],
  [/\b[A-Z]{5}\d{4}[A-Z]\b/i, 'a PAN'],
  [/(?<!\d)\d{9,18}(?!\d)/, 'an account or card number'],
  [/(?<!\d)(\d{4}[\s-]){3}\d{4}(?!\d)/, 'a card number'],
  [/(\+91[\s-]?)?(?<!\d)[6-9]\d{9}(?!\d)/, 'a phone number'],
  [/[\w.+-]+@[\w-]+\.[\w.]+/, 'an email address'],
  [/[\w.-]+@[a-z]{2,}\b(?!\.)/i, 'a UPI handle'],
  [/\b[A-Z]{4}0[A-Z0-9]{6}\b/i, 'an IFSC code'],
];

/** The kinds of personal data in a text. */
export const personalIn = (text) => PATTERNS.filter(([re]) => re.test(text)).map(([, what]) => what);
