// Connect a cloud model in two steps: paste a key, then pick a model and use it for hard questions.
import { api, button, el, field, fill, folded, message, options, say } from '../lib/util.js';

/** showTest(name, result) shows a connection test. */
export function cloudForm({ onChange, showTest }) {
  let presets = [], connected = null;   // connected: the provider, once the key works
  const preset = el('select', { onchange: start });
  const key = el('input', { type: 'password' }), url = el('input');
  const note = el('p', { class: 'muted small wide' }), msg = message();
  const model = el('select');
  const second = el('div', { class: 'wide', hidden: true }, field('Model', model), el('div', { class: 'actions' },
    button('Test it', test), button('Use for hard questions', use, { class: 'primary' })));
  const form = el('form', { class: 'form', autocomplete: 'off' }, field('Provider', preset), field('API key', key), note,
    el('div', { class: 'wide' }, folded('Other address', field('Base URL', url))),
    el('div', { class: 'actions' }, el('button', { type: 'submit' }, 'Connect')), second, msg);
  const chosen = () => presets.find((p) => p.id === preset.value);

  api('GET', '/api/settings/presets').then((list) => {
    presets = list;
    fill(preset, ...options(list.map((p) => [p.id, p.label])));
    start();
  }).catch((e) => say(msg, e.message, false));

  function start() {
    const p = chosen();
    connected = null;
    second.hidden = true;
    url.value = p.base_url;
    key.placeholder = p.type === 'ollama' ? 'not needed' : '';
    fill(note, p.note ? `${p.note} ` : null, p.key_url ? el('a', { href: p.key_url, target: '_blank', rel: 'noopener noreferrer' }, 'Get a key') : null);
    say(msg, '');
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const p = chosen(), typed = key.value.trim();
    say(msg, 'Connecting…');
    try {
      const existing = (await api('GET', '/api/settings/providers')).find((x) => x.name === p.label);
      if (!existing && !typed && p.type !== 'ollama') throw new Error('Paste an API key first.');
      const data = { type: p.type, base_url: url.value.trim(), ...(typed ? { api_key: typed } : {}) };
      connected = existing ? await api('PUT', `/api/settings/providers/${existing.id}`, data)
        : await api('POST', '/api/settings/providers', { name: p.label, context_length: p.context_length, ...data });
      key.value = '';   // never keep the key in the page
      const models = await api('POST', `/api/settings/providers/${connected.id}/models`);
      const label = (m) => `${m.id}${m.id === p.recommended ? ' (recommended)' : ''}${m.chat ? '' : ' (not a chat model)'}`;
      fill(model, ...options(models.map((m) => [m.id, label(m)]), connected.model || p.recommended));
      second.hidden = false;
      say(msg, 'Connected. Pick a model.', true);
      onChange();
    } catch (err) { say(msg, err.message, false); }
  });

  const saveModel = () => api('PUT', `/api/settings/providers/${connected.id}`, { model: model.value });

  async function test() {
    say(msg, 'Testing…');
    try {
      await saveModel();
      const r = await api('POST', `/api/settings/providers/${connected.id}/test`);
      showTest(`${connected.name} · ${model.value}`, r);
      say(msg, r.ok ? 'It works.' : 'Some checks failed: see the result below.', r.ok);
      onChange();
    } catch (e) { say(msg, e.message, false); }
  }

  async function use() {
    try {
      await saveModel();
      await api('PUT', '/api/settings/roles/escalation', { provider_id: connected.id, model: model.value });
      say(msg, `Ready: answers now have an "Ask ${connected.name}" button.`, true);
      onChange();
    } catch (e) { say(msg, e.message, false); }
  }
  return form;
}
