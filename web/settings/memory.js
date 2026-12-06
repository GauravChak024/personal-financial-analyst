// The facts the assistant remembers about you: add, edit, delete.
import { api, button, el, fill, message, muted, say } from '../lib/util.js';

const TOPICS = { tax_regime: 'Tax regime', salary_account: 'Salary account', employer: 'Employer', income_type: 'Income type', monthly_rent: 'Monthly rent',
  home_loan: 'Home loan', age_band: 'Age', city: 'City', dependents: 'Dependents', goal: 'Goal', other: 'Other' };
const topicName = (key) => TOPICS[key] ?? key;

export function memorySection() {
  const list = el('ul', { class: 'facts-list' }), msg = message();
  const topic = el('select', { 'aria-label': 'Topic' });
  const fact = el('input', { required: true, maxlength: '160', placeholder: 'e.g. Salary comes into the HDFC account', 'aria-label': 'Fact' });

  async function load() {
    const facts = await api('GET', '/api/memory?status=confirmed');
    fill(list, ...facts.map(row), facts.length ? null : muted('Nothing saved yet.'));
  }

  async function change(method, path, body, done) {
    try {
      const r = await api(method, path, body);
      say(msg, r?.replaced?.length ? 'Saved. It replaces the earlier fact on that topic.' : done, true);
      await load();
    } catch (e) { say(msg, e.message, false); }
  }

  function row(f) {
    const text = el('input', { value: f.fact, maxlength: '160', 'aria-label': `${topicName(f.key)}: edit` });
    const remove = () => confirm(`Delete "${f.fact}"? The chat will no longer use it.`) && change('DELETE', `/api/memory/${f.id}`, undefined, 'Deleted.');
    return el('li', {}, el('span', { class: 'muted' }, topicName(f.key)), text,
      button('Save', () => change('PATCH', `/api/memory/${f.id}`, { fact: text.value }, 'Saved.')), button('Delete', remove, { class: 'quiet' }));
  }

  const form = el('form', { class: 'add-fact' }, topic, fact, el('button', { type: 'submit' }, 'Add'));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    await change('POST', '/api/memory', { key: topic.value, fact: fact.value }, 'Saved.');
    fact.value = '';
  });

  api('GET', '/api/memory/status').then(({ keys }) => { fill(topic, ...keys.map((k) => el('option', { value: k }, topicName(k)))); return load(); })
    .catch((e) => say(msg, e.message, false));
  return el('div', {}, list, form, msg);
}
