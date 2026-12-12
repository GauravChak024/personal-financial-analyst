// The Steps panel: what happened between the question and the answer, as bars on one time line.
import { api, button, el, fill, muted, plural } from '../lib/util.js';
import { toolLabel } from './stream.js';

const seconds = (ms) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);
const MODEL_STEP = { router: 'Pick a skill', agent: 'Model' };

function details(s) {
  if (s.type === 'tool') return [seconds(s.ms), s.outcome === 'error' ? 'error' : s.rows === null ? '' : plural(s.rows, 'row')];
  const read = s.prompt_tokens ? `read ${s.prompt_tokens.toLocaleString('en-IN')}${s.cache_tokens ? `, ${Math.round(100 * s.cache_tokens / s.prompt_tokens)}% from cache` : ''}` : '';
  return [seconds(s.ms), read, s.completion_tokens ? `wrote ${s.completion_tokens}` : ''];
}

function bar(s, total) {
  const line = el('div', { class: `bar ${s.type}` });
  line.style.marginLeft = `${Math.min(99, 100 * s.start_ms / total)}%`;
  line.style.width = `${Math.max(1, 100 * Math.min(s.ms, total - s.start_ms) / total)}%`;
  return el('li', {}, el('strong', {}, s.type === 'tool' ? toolLabel(s.name) : MODEL_STEP[s.name] ?? s.name),
    el('span', { class: 'muted small' }, details(s).filter(Boolean).join(' · ')), el('div', { class: 'track' }, line));
}

export async function showTrace(panel, id, onClose) {
  const head = el('div', { class: 'side-head' }, el('h2', {}, 'Steps'), button('Close', onClose));
  panel.hidden = false;
  fill(panel, head, muted('Loading…'));
  try {
    const t = await api('GET', `/api/messages/${encodeURIComponent(id)}/trace`);
    if (t.cached) return fill(panel, head, muted('This answer was replayed from an earlier one, because nothing it depends on has changed. No model ran.'));
    const total = Math.max(t.total_ms ?? 0, ...t.steps.map((s) => s.start_ms + s.ms), 1);
    return fill(panel, head,
      muted([seconds(total), plural(t.model_calls, 'model call'), plural(t.tool_calls, 'tool call'),
        `${(t.prompt_tokens + t.completion_tokens).toLocaleString('en-IN')} tokens`].join(' · ')),
      el('ol', { class: 'steps' }, ...t.steps.map((s) => bar(s, total))),
      muted('Tokens read from cache cost almost no time: the model server had seen that part of the prompt before.'));
  } catch (e) { return fill(panel, head, el('p', { class: 'bad' }, `Not available: ${e.message}`)); }
}
