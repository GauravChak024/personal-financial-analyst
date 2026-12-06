// The Feedback panel: turn a disliked answer into a test question. The question is rewritten for the made-up test
// year, and the server refuses text that looks personal.
import { api, button, el, field, fill, message, muted, say } from '../lib/util.js';
import { renderMarkdown } from '../lib/markdown.js';

export async function showEvalCases(panel, onClose) {
  panel.hidden = false;
  fill(panel, muted('Loading…'));
  async function draw(notice = null) {
    try {
      const [waiting, all] = await Promise.all([api('GET', '/api/feedback?status=candidate'), api('GET', '/api/feedback')]);
      const count = (test) => all.filter(test).length;
      fill(panel,
        el('div', { class: 'side-head' }, el('h2', {}, 'Feedback'), button('Close', onClose)),
        muted(`${count((r) => r.rating === 'up')} liked · ${count((r) => r.rating === 'down')} disliked · ${count((r) => r.case_status === 'accepted')} now test questions`),
        notice ? el('p', { class: 'ok' }, notice) : null,
        waiting.length ? null : muted('Nothing waiting. An answer you mark with 👎 shows up here.'),
        ...waiting.map((row) => item(row, draw)));
    } catch (e) { fill(panel, el('p', { class: 'bad' }, `Feedback is not available: ${e.message}`)); }
  }
  await draw();
}

function item(row, redraw) {
  const slot = el('div');
  const reject = async () => { await api('POST', `/api/feedback/${row.message_id}/reject`); redraw(); };
  return el('section', { class: 'feedback-item' },
    el('strong', {}, row.question), el('div', { class: 'quote muted small' }, ...renderMarkdown(row.answer)),
    row.correction ? el('p', {}, `What was wrong: ${row.correction}`) : null,
    el('div', { class: 'actions' }, button('Make a test question', () => fill(slot, caseForm(row, redraw)), { class: 'primary' }), button('Not a case', reject)),
    slot);
}

const list = (text) => text.split(',').map((x) => x.trim()).filter(Boolean);

function caseForm(row, redraw) {
  const msg = message();
  const check = (name, text) => el('label', { class: 'check' }, el('input', { type: 'checkbox', name }), text);
  const question = el('textarea', { name: 'question', rows: '2', maxlength: '300' });
  question.value = row.question ?? '';
  const form = el('form', { class: 'case' },
    muted('Rewrite it for the made-up year: none of your own amounts, names or account details.'),
    field('Question', question),
    field('Expected skill', el('input', { name: 'skill', value: row.skill ?? '', maxlength: '40' })),
    field('Must mention (commas between)', el('input', { name: 'names', placeholder: 'e.g. Swiggy, March 2026' })),
    field('Must not mention', el('input', { name: 'absent', placeholder: 'e.g. transfer' })),
    check('refuse', 'Must give no rupee figures'), check('no_advice', 'Must give no product advice'),
    field('Note', el('input', { name: 'note', maxlength: '300', placeholder: 'What the answer got wrong, in general words' })),
    check('synthetic_safe', 'This holds none of my own data'),
    el('div', { class: 'actions' }, el('button', { type: 'submit' }, 'Save')), msg);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = new FormData(form);
    try {
      const out = await api('POST', `/api/feedback/${row.message_id}/case`, {
        question: d.get('question'), skill: d.get('skill').trim(), names: list(d.get('names')), absent: list(d.get('absent')),
        refuse: d.has('refuse'), no_advice: d.has('no_advice'), note: d.get('note'), synthetic_safe: d.has('synthetic_safe') });
      redraw(`Saved as ${out.case.id}.`);
    } catch (err) { say(msg, err.message, false); }
  });
  return form;
}
