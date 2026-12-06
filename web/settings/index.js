// The Settings page: what the assistant remembers, which model does what, and the models it can reach.
import { api, el, fill, muted } from '../lib/util.js';
import { cloudForm } from './cloud.js';
import { memorySection } from './memory.js';
import { providersSection } from './providers.js';
import { rolesTable } from './roles.js';

const ui = {};

export function init(root) {
  const keys = muted('');
  ui.roles = el('div');
  ui.providers = providersSection({ onChange: refresh });
  root.append(
    el('div', { class: 'page-head' }, el('h1', {}, 'Settings')),
    el('h2', {}, 'Memory'),
    muted('Facts about you that every conversation knows. The chat suggests them; nothing is kept until you save it.'), memorySection(),
    el('h2', {}, 'Which model does what'),
    muted('Everything runs on this laptop unless you choose otherwise here.'), ui.roles,
    el('h2', {}, 'Connect a cloud model'),
    muted('For hard questions only, and only when you ask for it under an answer. It gets totals, never single transactions, unless you allow that.'),
    keys,
    cloudForm({ onChange: refresh, showTest: ui.providers.showTest }),
    el('h2', {}, 'Models'), ui.providers.node);
  refresh();
  api('GET', '/api/settings/key-place').then(({ place }) => { keys.textContent = `API keys are kept in ${place}, never in a file.`; }).catch(() => {});
}

async function refresh() {
  try {
    const [providers, roles] = await Promise.all([api('GET', '/api/settings/providers'), api('GET', '/api/settings/roles')]);
    ui.providers.draw(providers);
    fill(ui.roles, rolesTable(roles, providers, refresh));
  } catch (e) { fill(ui.roles, el('p', { class: 'bad' }, e.message)); }
}
