// Turns a disliked answer into an eval case. Text that looks like the user's own data is refused.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { ValidationError } from '../lib/errors.js';
import { personalIn } from '../lib/personal.js';

const LONG_NUMBER = /(?<!\d)(?!(19|20)\d\d(?!\d))\d[\d,]{3,}/;   // 4+ digits that aren't a year

/** Cases go into git, so even a bare amount like 2,500 counts as personal here. */
export function personalBits(text) {
  return [...personalIn(text), ...(LONG_NUMBER.test(text) ? ['a number with 4 or more digits'] : [])];
}

const SKILL = /^[a-z][a-z-]{1,39}$/;

function words(v, field) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > 8) throw new ValidationError(`${field}: a list of at most 8 words or phrases`);
  return v.map((w) => {
    const s = typeof w === 'string' ? w.trim() : '';
    if (!s || s.length > 60) throw new ValidationError(`${field}: each 1–60 characters`);
    return s;
  });
}

function text(v, field, max, required = false) {
  const s = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
  if (required && !s) throw new ValidationError(`${field}: required`);
  if (s.length > max) throw new ValidationError(`${field}: at most ${max} characters`);
  return s;
}

/** The form → a case body (without id), or a ValidationError saying what to fix. */
export function checkCase(body = {}) {
  if (body.synthetic_safe !== true) throw new ValidationError('synthetic_safe: confirm the case holds none of your own data');
  const c = {
    question: text(body.question, 'question', 300, true),
    skill: text(body.skill, 'skill', 40, true),
    names: words(body.names, 'names'),
    absent: words(body.absent, 'absent'),
    refuse: body.refuse === true,
    no_advice: body.no_advice === true,
    note: text(body.note, 'note', 300),
  };
  if (!SKILL.test(c.skill)) throw new ValidationError('skill: a skill name such as spending-questions');
  if (!c.names.length && !c.absent.length && !c.refuse && !c.no_advice) {
    throw new ValidationError('say what a good answer does: a word it must mention, one it must not, refuse figures, or no advice');
  }
  const all = [c.question, c.note, ...c.names, ...c.absent].join('\n');
  const found = personalBits(all);
  if (found.length) throw new ValidationError(`looks like your own data (${found.join(', ')}): rewrite it for the synthetic year`);
  return c;
}

/** The JSONL case file: read the ids in it, append one case with the next id (fb01, fb02, …). */
export function createCaseFile(path) {
  const ids = () => (existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter((l) => l.trim())
    .map((l) => { try { return JSON.parse(l).id; } catch { return null; } }).filter(Boolean) : []);
  return {
    path,
    ids,
    append(c) {
      const n = Math.max(0, ...ids().map((id) => Number(/^fb(\d+)$/.exec(id)?.[1] ?? 0))) + 1;
      const id = `fb${String(n).padStart(2, '0')}`;
      mkdirSync(dirname(path), { recursive: true });
      appendFileSync(path, `${JSON.stringify({ id, ...c })}\n`, 'utf8');
      return { id, ...c };
    },
  };
}
