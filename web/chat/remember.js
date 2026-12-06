// "Remember this?" under an answer: facts the model noticed in the question. Nothing is kept until you press Save.
import { api, button, el } from '../lib/util.js';

const EVERY_MS = 1500, GIVE_UP_MS = 60_000;
let proposals = new Map();   // message id → proposed facts of the open conversation
let watching = null;

export async function loadProposals(conversationId) {
  const facts = await api('GET', `/api/memory?status=proposed&conversation_id=${encodeURIComponent(conversationId)}`);
  proposals = Map.groupBy(facts, (f) => f.message_id);
}

export function rememberBoxes(messageId, redraw) {
  const facts = proposals.get(messageId);
  if (!facts?.length) return null;
  const decide = async (fact, step) => {
    try {
      await api('POST', `/api/memory/${fact.id}/${step}`);
      proposals.set(messageId, proposals.get(messageId).filter((f) => f !== fact));
    } catch (e) { fact.error = e.message; }
    redraw();
  };
  return el('div', {}, ...facts.map((f) => el('div', { class: 'remember' },
    el('span', { class: 'muted' }, 'Remember this?'), el('span', {}, f.fact), f.error ? el('span', { class: 'bad' }, f.error) : null,
    el('div', { class: 'actions' }, button('Save', () => decide(f, 'confirm'), { class: 'primary' }), button('Not now', () => decide(f, 'dismiss'))))));
}

/** Facts are looked for in the background after an answer: wait for that, then show what it found. */
export function watchProposals(conversationId, messageId, redraw) {
  clearInterval(watching);
  const started = Date.now();
  watching = setInterval(async () => {
    try {
      const { proposer } = await api('GET', '/api/memory/status');
      const looked = !proposer.enabled || proposer.last?.message_id === messageId;
      if (!looked && Date.now() - started < GIVE_UP_MS) return;
      clearInterval(watching);
      await loadProposals(conversationId);
      if (proposals.has(messageId)) redraw();
    } catch { clearInterval(watching); }
  }, EVERY_MS);
}

export const stopWatching = () => clearInterval(watching);
