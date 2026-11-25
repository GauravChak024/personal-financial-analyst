// What you can do with an import that didn't pass: enter the statement totals, commit with a note, discard, or have the
// layout read again.
import { api, button, el, field, message, muted, say } from '../lib/util.js';

/** onDone(import): called with the changed import. */
export function decisionNodes(imp, onDone) {
  const review = imp.status === 'needs_review';
  const unreadable = imp.status === 'failed' && !imp.report?.parse && imp.error_code !== 'no_table';
  if (!review && !unreadable) return [];
  const msg = message();
  const send = async (path, body, note = '') => {
    say(msg, note);
    try { onDone(await api('POST', `/api/imports/${imp.id}/${path}`, body)); } catch (e) { say(msg, e.message, false); }
  };
  return [...(review ? [el('h3', {}, 'What to do with it'), ...decide(imp, send, msg)] : []), rereadButton(send), msg];
}

function decide(imp, send, msg) {
  const { report } = imp;
  const note = el('input', { maxlength: '500', placeholder: 'Why these rows are right anyway', 'aria-label': 'Note', size: '40' });
  const commit = () => (note.value.trim() ? send('commit', { note: note.value }) : say(msg, 'Say why in the note first.', false));
  return [
    report?.account_mismatch ? el('p', {}, 'The file names a different account than the one you chose. If yours is right, say so in the note and save; otherwise discard it.') : null,
    report?.reconcile?.method === 'none' ? totalsForm(send, msg) : null,
    el('div', { class: 'actions' }, note, button('Save anyway', commit), button('Discard', () => send('discard'))),
  ];
}

function totalsForm(send, msg) {
  const rupees = () => el('input', { inputmode: 'decimal', placeholder: '0.00', required: true });
  const debits = rupees(), credits = rupees();
  const form = el('form', { class: 'form' },
    field('Total debits ₹ (purchases, fees)', debits), field('Total credits ₹ (payments, refunds)', credits),
    el('div', { class: 'actions' }, el('button', { type: 'submit' }, 'Check totals and save'), muted('Both are in the statement\'s summary.')));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const totals = { debits_paise: toPaise(debits.value), credits_paise: toPaise(credits.value) };
    if (Object.values(totals).includes(null)) say(msg, 'Enter both totals in rupees, like 12,345.67', false);
    else send('commit', { statement_totals: totals });
  });
  return form;
}

const rereadButton = (send) => el('div', { class: 'actions' },
  button('Read the layout again', () => send('reinfer', undefined, 'Reading the file again… this can take a minute.')),
  el('span', { class: 'muted small' }, 'Use this if the columns look mixed up.'));

/** "12,345.67" → 1234567 paise without floating point, or null. */
function toPaise(text) {
  const m = text.trim().replace(/[₹,\s]/g, '').match(/^(\d+)(?:\.(\d{1,2}))?$/);
  return m ? Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0')) : null;
}
