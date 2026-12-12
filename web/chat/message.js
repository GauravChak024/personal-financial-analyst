// One message of the thread: the answer, its evidence chips and chart, and the quiet row underneath.
import { button, el, modelName, muted } from '../lib/util.js';
import { renderMarkdown } from '../lib/markdown.js';
import { chartParts } from './answer-chart.js';
import { correctionBox, thumbs } from './feedback.js';
import { rememberBoxes } from './remember.js';
import { toolLabel } from './stream.js';

/** ctx: { question, busy, hosted, redraw, ask, askHosted, openEvidence, openTrace } */
export function messageNode(m, ctx) {
  if (m.role === 'user') return el('div', { class: 'turn user' }, el('div', { class: 'bubble' }, m.content));
  const finished = m.status !== 'streaming';
  const chart = chartParts(m, ctx.question, ctx.redraw);
  return el('div', { class: 'turn assistant' },
    el('div', { class: 'answer' }, ...renderMarkdown(m.content || (finished ? '' : '…'))),
    m.status === 'error' ? el('p', { class: 'bad' }, `Failed: ${m.error ?? m.error_code ?? 'unknown error'}`) : null,
    m.status === 'aborted' ? muted('Stopped before the answer was finished.') : null,
    m.budget_exhausted ? muted('It ran out of steps or time, so this may be incomplete.') : null,
    m.unverified_numbers?.length ? el('p', { class: 'bad' }, `Not found in the results, so check: ${m.unverified_numbers.join(', ')}`) : null,
    m.tool_calls?.length ? el('div', { class: 'chips' }, ...m.tool_calls.map((c) => evidenceChip(c, ctx)), chart.button) : null,
    chart.figure,
    rememberBoxes(m.id, ctx.redraw),
    finished && !ctx.busy ? footer(m, ctx) : null,
    finished && !ctx.busy ? correctionBox(m, ctx.redraw) : null);
}

function evidenceChip(call, ctx) {
  const summary = call.summary ? ` · ${call.summary}` : call.evidence_id ? '' : ' …';
  return button(toolLabel(call.name) + summary, () => ctx.openEvidence(call.evidence_id),
    { class: 'chip', disabled: !call.evidence_id, title: 'Show where this came from' });
}

function footer(m, ctx) {
  const { question, hosted } = ctx;
  const quiet = (label, onclick, title) => button(label, onclick, { class: 'quiet', title });
  return el('div', { class: 'turn-foot' }, ...thumbs(m, ctx.redraw),
    question ? quiet('Think harder', () => ctx.ask(question, { thinking: true }), 'Ask again with thinking on: slower, better for hard questions') : null,
    question && m.cached_from ? quiet('Work it out again', () => ctx.ask(question)) : null,
    question && hosted && !m.data_left_laptop ? quiet(`Ask ${hosted.name}`, () => ctx.askHosted(question), 'Ask the hosted model, in a new conversation') : null,
    m.id ? quiet('Steps', () => ctx.openTrace(m.id), 'Every model call and tool call behind this answer, with times and tokens') : null,
    el('span', { class: 'meta' }, origin(m)));
}

const origin = (m) => [m.cached_from ? 'same answer as before' : '', m.model && modelName(m.model), m.thinking ? 'with thinking' : '',
  m.data_left_laptop ? 'sent to a cloud model' : m.model ? 'stayed on this laptop' : ''].filter(Boolean).join(' · ');
