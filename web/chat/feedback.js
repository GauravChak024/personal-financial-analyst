// 👍 and 👎 under an answer, with an optional note on what was wrong.
import { api, button, el } from '../lib/util.js';

let ratings = new Map();   // message id → its rating, for the open conversation
let editing = null;        // the message whose note is being written

export async function loadRatings(conversationId) {
  const rows = await api('GET', `/api/feedback?conversation_id=${encodeURIComponent(conversationId)}`);
  ratings = new Map(rows.map((r) => [r.message_id, r]));
  editing = null;
}

async function rate(m, body, redraw) {
  try {
    const row = await api('PUT', `/api/feedback/${m.id}`, body);
    if (row.rating) ratings.set(m.id, row); else ratings.delete(m.id);
    editing = body.rating === 'down' && body.correction === undefined ? m.id : null;
  } catch (e) { ratings.set(m.id, { ...ratings.get(m.id), error: e.message }); }
  redraw();
}

export function thumbs(m, redraw) {
  if (!m.id || !['done', 'error'].includes(m.status)) return [];
  const current = ratings.get(m.id)?.rating;
  return [['up', '👍', 'Good answer'], ['down', '👎', 'Bad answer']].map(([rating, icon, label]) =>
    button(icon, () => rate(m, { rating: current === rating ? null : rating }, redraw),
      { class: current === rating ? 'thumb on' : 'thumb', 'aria-label': label, title: label, 'aria-pressed': String(current === rating) }));
}

/** Under a disliked answer: what was wrong with it, or the box to write that in. */
export function correctionBox(m, redraw) {
  const row = ratings.get(m.id);
  if (row?.error) return el('p', { class: 'bad small' }, row.error);
  if (row?.rating !== 'down') return null;
  const edit = (id) => { editing = id; redraw(); };
  if (editing !== m.id) {
    return el('p', { class: 'muted small' }, row.correction ? `What was wrong: ${row.correction} ` : '',
      button(row.correction ? 'Edit' : 'Say what was wrong', () => edit(m.id), { class: 'link' }));
  }
  const note = el('textarea', { rows: '2', maxlength: '1000', placeholder: 'What was wrong? e.g. "counted the card bill as spending"', 'aria-label': 'What was wrong' });
  note.value = row.correction ?? '';
  return el('div', { class: 'correction' }, note, el('div', { class: 'actions' },
    button('Save', () => rate(m, { rating: 'down', correction: note.value }, redraw), { class: 'primary' }), button('Cancel', () => edit(null))));
}
