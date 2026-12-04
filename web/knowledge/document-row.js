// One document in the list: its status, whether it is in force, and what you can do with it.
import { button, el, folded, linkButton, plural, tableRow } from '../lib/util.js';
import { menuButton } from '../lib/menu.js';

const STATUS = { queued: ['waiting', 'muted'], ingesting: ['indexing', 'muted'], ready: ['ready', 'ok'], failed: ['failed', 'bad'] };
const VALIDITY = { active: ['in force', 'ok'], expired: ['expired', 'bad'], upcoming: ['not yet', 'muted'] };
const COLLECTION = { personal: 'personal', 'tax-rules': 'tax rules', 'web-cache': 'web page' };
const note = (...text) => el('div', { class: 'muted small' }, ...text);

/** act(method, path, body, done) sends a change and refreshes the list. */
export function documentRow(d, act) {
  const path = `/api/documents/${d.id}`;
  const remove = () => confirm(`Delete "${d.title}"? Its file and its index entries are removed.`) && act('DELETE', path, undefined, `Deleted "${d.title}".`);
  return tableRow(
    el('td', {}, d.title, note([d.pages ? plural(d.pages, 'page') : '', d.chunks ? plural(d.chunks, 'section') : ''].filter(Boolean).join(', '))),
    el('td', {}, d.doc_type.replaceAll('_', ' '), note([COLLECTION[d.collection] ?? d.collection, d.tax_year].filter(Boolean).join(', '))),
    validityCell(d, act), statusCell(d), sourceCell(d),
    menuButton(`Options for "${d.title}"`, [
      { label: 'Index again', onclick: () => act('POST', `${path}/reingest`, undefined, `Indexing "${d.title}" again.`) },
      { label: 'Delete', onclick: remove, danger: true }]));
}

function statusCell(d) {
  const [label, cls] = STATUS[d.status] ?? [d.status, 'muted'];
  return el('td', {}, el('span', { class: cls }, label),
    d.job?.status === 'running' ? el('progress', { max: '100', value: String(d.job.progress), 'aria-label': `${d.title}: indexing` }) : null,
    d.error ? note(d.error) : null,
    d.warnings?.length ? folded(plural(d.warnings.length, 'warning'), el('ul', {}, ...d.warnings.map((w) => el('li', {}, String(w))))) : null);
}

function sourceCell(d) {
  if (!d.source_url) return el('td', { class: 'muted break' }, d.file_name ?? 'upload');
  return el('td', { class: 'break small' }, d.source_url, d.watched ? note(`checked daily${d.last_checked_at ? `, last on ${d.last_checked_at.slice(0, 10)}` : ''}`) : null);
}

/** In force or not, and the dates that decide it. An expired document is left out of answers. */
function validityCell(d, act) {
  const [label, cls] = VALIDITY[d.validity];
  const dates = [d.valid_from ? `from ${d.valid_from}` : '', d.valid_until ? `until ${d.valid_until}` : ''].filter(Boolean).join(' ');
  const cell = el('td', {}, el('span', { class: cls }, label), dates ? note(dates) : null, d.validity === 'expired' ? note('Left out of answers.') : null,
    note(linkButton(dates ? 'Change dates' : 'Set dates', () => cell.replaceWith(datesCell(d, act, cell)))));
  return cell;
}

function datesCell(d, act, before) {
  const day = (value) => el('input', { type: 'date', value: value ?? '' });
  const from = day(d.valid_from), until = day(d.valid_until);
  const form = el('form', { class: 'case' }, el('label', {}, 'From', from), el('label', {}, 'Until', until),
    el('div', { class: 'actions' }, el('button', { type: 'submit' }, 'Save'), button('Cancel', () => cell.replaceWith(before))));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    act('PATCH', `/api/documents/${d.id}`, { valid_from: from.value || null, valid_until: until.value || null }, `Dates of "${d.title}" saved.`);
  });
  const cell = el('td', {}, form);
  return cell;
}
