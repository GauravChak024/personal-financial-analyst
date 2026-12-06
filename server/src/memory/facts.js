// What a memory fact may look like, and how many go into a question.
import { ValidationError } from '../lib/errors.js';

export const KEYS = ['tax_regime', 'salary_account', 'employer', 'income_type', 'monthly_rent', 'home_loan', 'age_band',
  'city', 'dependents', 'goal', 'other'];
export const SOURCES = ['stated', 'learned'];
const MAX_FACT_CHARS = 160;
const CHAT_MAX_FACTS = 12;
const CHAT_MAX_CHARS = 800;

/** A fact's text made tidy: one line, single spaces, trimmed. */
const tidyFact = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

/** Same fact? Case, spacing and ending punctuation don't count. */
export const sameFact = (a, b) => tidyFact(a).toLowerCase().replace(/[.!]+$/, '') === tidyFact(b).toLowerCase().replace(/[.!]+$/, '');

/** Check a fact from the API or the proposer → { key, fact }. Throws ValidationError. */
export function checkFact({ key, fact } = {}) {
  if (!KEYS.includes(key)) throw new ValidationError(`key: one of ${KEYS.join(', ')}`);
  const text = tidyFact(fact);
  if (!text) throw new ValidationError('fact: write the fact');
  if (text.length > MAX_FACT_CHARS) throw new ValidationError(`fact: at most ${MAX_FACT_CHARS} characters`);
  return { key, fact: text };
}

/** Confirmed facts (newest first) → what the chat request carries: at most 12 facts and ~800 characters. */
export function capForChat(facts) {
  const out = [];
  let chars = 0;
  for (const f of facts) {
    if (out.length >= CHAT_MAX_FACTS || chars + f.fact.length > CHAT_MAX_CHARS) break;
    out.push({ key: f.key, fact: f.fact });
    chars += f.fact.length;
  }
  return out;
}
