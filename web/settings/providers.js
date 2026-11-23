// The models the app can reach: what each may see, and a test for each.
import { api, button, el, fill, message, modelName, say, select, table, tableRow, when } from '../lib/util.js';

const MAY_SEE = [['aggregates', 'totals only'], ['raw_rows', 'single transactions too']];

export function providersSection({ onChange }) {
  const body = el('tbody'), msg = message(), result = el('pre', { class: 'mono', hidden: true });

  /** Do something to a provider, then draw the page again. */
  async function change(what) {
    try { await what(); onChange(); } catch (e) { say(msg, e.message, false); }
  }
  const path = (p) => `/api/settings/providers/${p.id}`;

  function showTest(name, r) {
    result.hidden = false;
    result.className = `mono ${r.ok ? 'ok' : 'bad'}`;
    result.textContent = [`${name}: ${r.ok ? 'all checks passed' : 'some checks failed'}`, '', ...r.results.map((c) =>
      `${c.ok ? 'PASS' : 'FAIL'}  ${c.check.padEnd(15)} ${String(c.ms).padStart(6)} ms  ${typeof c.detail === 'string' ? c.detail : JSON.stringify(c.detail)}`)].join('\n');
  }

  const test = (p) => change(async () => {
    say(msg, `Testing ${p.name}…`);
    showTest(p.name, await api('POST', `${path(p)}/test`));
    say(msg, '');
  });
  const remove = (p) => confirm(`Delete "${p.name}"? Its stored API key is removed too.`) && change(() => api('DELETE', path(p)));

  function maySee(p) {
    if (p.privacy_mode === 'local') return 'everything: it is on this laptop';
    const choice = select({ 'aria-label': `What ${p.name} may see` }, MAY_SEE, p.privacy_mode);
    choice.addEventListener('change', () => change(() => api('PUT', path(p), { privacy_mode: choice.value })));
    return choice;
  }

  function row(p) {
    const last = p.last_test ? el('td', { class: p.last_test.ok ? 'ok' : 'bad' }, p.last_test.ok ? 'passed' : 'failed', el('div', { class: 'muted small' }, when(p.last_test.tested_at))) : 'never';
    return tableRow(el('td', {}, p.name, el('div', { class: 'muted small break' }, p.base_url)), p.model ? modelName(p.model) : '—', maySee(p), p.has_key ? `…${p.key_last4}` : '—', last,
      el('div', { class: 'actions' }, button('Test', () => test(p)), p.privacy_mode === 'local' ? null : button('Delete', () => remove(p), { class: 'quiet' })));
  }

  return {
    node: el('div', {}, table(['Name', 'Model', 'May see', 'Key', 'Last test', ''], body), msg, result),
    draw: (providers) => fill(body, ...providers.map(row)),
    showTest,
  };
}
