// The rules packs: one file per tax year. A pack is used only after you approve it, which runs its tests.
import { button, el, folded, table, tableRow } from '../lib/util.js';

const list = (items) => el('ul', {}, ...items.map((text) => el('li', {}, text)));
const failure = (t) => `${t.name}: ${t.error ?? t.diffs.map((d) => `${d.path} expected ${d.expected}, got ${d.actual}`).join('; ')}`;

export function packsTable(packs, approve) {
  return table(['Tax year', 'Act', 'File', 'Tests', 'Not yet verified', 'Status', ''], packs.map((p) => {
    const failing = (p.results ?? []).filter((t) => !t.ok);
    return tableRow(el('td', { class: 'nowrap' }, p.tax_year), p.act ?? '—',
      el('td', { class: p.valid ? 'ok' : 'bad' }, p.valid ? 'valid' : p.problems.slice(0, 3).join('; ')),
      el('td', {}, p.tests_passed === null ? `${p.tests_total ?? 0}, not run` : `${p.tests_passed} of ${p.tests_total} pass`,
        failing.length ? folded(`${failing.length} failing`, list(failing.map(failure))) : null),
      p.unverified?.length ? folded(`${p.unverified.length} values`, list(p.unverified)) : 'none',
      el('td', { class: p.approved ? 'ok' : 'bad' }, p.approved ? `approved ${p.approved_at.slice(0, 10)}` : 'waiting for you'),
      p.valid ? button(p.approved ? 'Run the tests again' : 'Approve', () => approve(p.tax_year), { class: p.approved ? 'quiet' : 'primary' }) : '');
  }));
}
