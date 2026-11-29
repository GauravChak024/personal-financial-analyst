// The Chat page: conversations on the left, the thread in the middle, evidence on the right.
import { api, button, el, fill, muted } from '../lib/util.js';
import { conversationList } from './conversations.js';
import { showEvidence } from './evidence.js';
import { messageNode } from './message.js';
import { applyEvent, askStream } from './stream.js';

const TITLE_DELAY_MS = 4000;   // a better title is written in the background after the first answer
const SUGGESTIONS = [
  'How much did I spend on food delivery in the last 3 months?',
  'What did I spend last month, by category?',
  'List my card payments over ₹5,000 this year',
  'Which month did I spend the most on groceries?',
];

const ui = {};
const state = { id: null, messages: [], running: null, hosted: null };   // running: the AbortController of the open question

export function init(root) {
  ui.thread = el('div', { class: 'thread', 'aria-live': 'polite' });
  ui.status = el('p', { class: 'chat-status', role: 'status' });
  ui.evidence = el('aside', { class: 'evidence', hidden: true, 'aria-label': 'Evidence' });
  ui.input = el('textarea', { rows: '1', maxlength: '4000', placeholder: 'Ask about your money', 'aria-label': 'Your question' });
  ui.send = el('button', { type: 'submit' }, 'Send');
  ui.stop = button('Stop', () => state.running?.abort(), { hidden: true });
  ui.list = conversationList({ onOpen: open, onNew: startNew, current: () => state.id });

  const form = el('form', { class: 'ask' }, ui.input, ui.send, ui.stop);
  form.addEventListener('submit', (e) => { e.preventDefault(); ask(ui.input.value); });
  ui.input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); } });
  root.append(el('div', { class: 'chat' }, ui.list.node, el('section', { class: 'talk' }, ui.thread, ui.status, form), ui.evidence));
  draw();
  ui.list.load().catch((e) => { ui.status.textContent = `Could not load conversations: ${e.message}`; });
}

/** At every visit: a hosted model may have been set up in Settings since. */
export async function show() {
  const { hosted } = await api('GET', '/api/chat/status').catch(() => ({ hosted: null }));
  if (JSON.stringify(hosted) === JSON.stringify(state.hosted)) return;
  state.hosted = hosted;
  if (!state.running) redraw();
}

// ── conversations ──
async function open(id) {
  if (state.running) return;
  const { messages } = await api('GET', `/api/conversations/${id}/messages`);
  switchTo(id, messages);
}

function startNew() {
  if (state.running) return;
  switchTo(null, []);
  ui.input.focus();
}

function switchTo(id, messages) {
  Object.assign(state, { id, messages });
  closePanel();
  draw();
  ui.list.draw();
}

function closePanel() {
  ui.evidence.hidden = true;
  fill(ui.evidence);
}

// ── thread ──
function nodeFor(m, i) {
  const question = state.messages.slice(0, i).findLast((x) => x.role === 'user')?.content;
  return messageNode(m, { question, busy: Boolean(state.running), hosted: state.hosted, redraw, ask, askHosted,
    openEvidence: (id) => showEvidence(ui.evidence, id, closePanel) });
}

function draw() {
  fill(ui.thread, ...(state.messages.length ? state.messages.map(nodeFor) : [welcome()]));
  ui.thread.scrollTop = ui.thread.scrollHeight;
}

/** Draw again without jumping to the end, when something further up opens or closes. */
function redraw() {
  const top = ui.thread.scrollTop;
  draw();
  ui.thread.scrollTop = top;
}

const welcome = () => el('div', { class: 'welcome' }, el('h1', {}, 'What would you like to know?'),
  muted('Answers come from your own statements, and every figure can be traced to its source.'),
  el('div', { class: 'suggestions' }, ...SUGGESTIONS.map((q) => button(q, () => ask(q)))));

// ── asking ──
async function ask(text, { thinking = null, hosted = false } = {}) {
  const question = text.trim();
  if (!question || state.running) return;
  if (hosted) switchTo(null, []);
  const answer = { role: 'assistant', status: 'streaming', content: '', tool_calls: [] };
  state.messages.push({ role: 'user', content: question }, answer);
  state.running = new AbortController();
  ui.input.value = '';
  setBusy(true);
  draw();

  const onEvent = (ev) => {
    if (ev.type === 'conversation') state.id = ev.id;
    ui.status.textContent = applyEvent(answer, ev) ?? ui.status.textContent;
    ui.thread.lastElementChild.replaceWith(nodeFor(answer, state.messages.length - 1));
    ui.thread.scrollTop = ui.thread.scrollHeight;
  };
  try {
    await askStream({ conversation_id: state.id, message: question, thinking, hosted }, { signal: state.running.signal, onEvent });
  } catch (e) {
    Object.assign(answer, state.running.signal.aborted ? { status: 'aborted' } : { status: 'error', error: e.message });
  }
  state.running = null;
  setBusy(false);
  await afterAnswer();
}

function setBusy(busy) {
  ui.send.hidden = busy;
  ui.stop.hidden = !busy;
  ui.input.disabled = busy;
  ui.status.textContent = busy ? 'Sending…' : '';
  if (!busy) ui.input.focus();
}

/** Show the stored answer, then a better title when it is ready. */
async function afterAnswer() {
  if (state.id) await open(state.id).catch(draw); else draw();
  await ui.list.load().catch(() => {});
  if (state.messages.length === 2) setTimeout(() => ui.list.load().catch(() => {}), TITLE_DELAY_MS);
}

function askHosted(question) {
  const { name, model, privacy_mode: privacy } = state.hosted;
  const sent = privacy === 'raw_rows' ? 'Your question and any transactions it looks up are sent there.' : 'Your question and totals are sent there, never single transactions.';
  if (confirm(`Ask ${model} on ${name}? ${sent} This starts a new conversation.`)) ask(question, { hosted: true });
}
