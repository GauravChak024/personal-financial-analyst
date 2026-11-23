// Which model does which job. The hosted one for hard questions is off unless you set it.
import { api, button, el, message, say, select, table, tableRow } from '../lib/util.js';

const JOBS = { chat: 'Chat', deep_job: 'Year review', categorisation: 'Categories', titles: 'Titles and summaries', escalation: 'Hard questions (hosted)' };

export function rolesTable({ roles, optional, mapping }, providers, onChange) {
  const msg = message();
  const rows = roles.map((role) => {
    const now = mapping.find((m) => m.role === role);
    const choices = providers.map((p) => [p.id, p.name]);
    const provider = select({ 'aria-label': `Provider: ${JOBS[role]}` }, optional.includes(role) ? [['', 'Off'], ...choices] : choices, now?.provider_id ?? '');
    const model = el('input', { value: now?.model ?? '', 'aria-label': `Model: ${JOBS[role]}` });
    const save = async () => {
      const path = `/api/settings/roles/${role}`;
      try {
        if (provider.value) await api('PUT', path, { provider_id: Number(provider.value), model: model.value }); else await api('DELETE', path);
        await onChange();
      } catch (e) { say(msg, `${JOBS[role]}: ${e.message}`, false); }
    };
    return tableRow(JOBS[role], provider, model, button('Save', save));
  });
  return el('div', {}, table(['Job', 'Provider', 'Model', ''], rows), msg);
}
