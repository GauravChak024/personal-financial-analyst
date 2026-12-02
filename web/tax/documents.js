// Tax documents: mutual-fund statements, broker P&Ls and Form 16s. One whose checks fail waits until you accept or remove it.
import { api, button, el, field, fill, message, muted, plural, postForm, say, select, table, tableRow, when } from '../lib/util.js';

const KINDS = { cas: 'Mutual funds (CAS)', broker_pnl: 'Broker tax P&L', form16: 'Form 16' };
const STATUS = { committed: ['read', 'ok'], needs_review: ['needs review', 'bad'], failed: ['failed', 'bad'] };

export function documentsSection({ onChange }) {
  const body = el('tbody'), msg = message();

  async function load() {
    const rows = await api('GET', '/api/investments/imports');
    fill(body, ...(rows.length ? rows.map(row) : [tableRow(el('td', { colspan: '7', class: 'muted' }, 'No documents yet.'))]));
  }

  async function change(method, path, data) {
    try {
      await api(method, path, data);
      await load();
      onChange();
    } catch (e) { say(msg, e.message, false); }
  }
  const accept = (i) => {
    const note = prompt('Why can the failed check be ignored? This is kept with the document.');
    if (note) change('POST', `/api/investments/imports/${i.id}/accept`, { note });
  };
  const remove = (i) => confirm(`Remove ${i.file_name ?? 'this document'} and everything read from it?`) && change('DELETE', `/api/investments/imports/${i.id}`);

  function row(i) {
    const [label, cls] = STATUS[i.status] ?? [i.status, 'muted'];
    const failed = (i.checks ?? []).filter((c) => c.ok === false).map((c) => c.name).join('; ');
    const holds = { cas: plural(i.mf_transactions, 'transaction'), broker_pnl: plural(i.lots, 'sale'), form16: plural(i.tax_docs, 'certificate') };
    return tableRow(when(i.created_at), KINDS[i.kind] ?? i.kind, el('td', { class: 'break' }, i.file_name ?? ''),
      el('td', { class: cls }, label, i.error ? el('div', { class: 'muted small' }, i.error) : null), holds[i.kind] ?? '',
      el('td', { class: failed ? 'bad' : '' }, failed || (i.checks?.length ? 'all passed' : '—'), i.review_note ? el('div', { class: 'muted small' }, `accepted: ${i.review_note}`) : null),
      el('td', {}, el('div', { class: 'actions' }, i.status === 'needs_review' ? button('Accept…', () => accept(i)) : null, button('Remove', () => remove(i), { class: 'quiet' }))));
  }

  load().catch((e) => say(msg, e.message, false));
  return el('div', {}, uploadForm(msg, async () => { await load(); onChange(); }),
    table(['When', 'Kind', 'File', 'Status', 'Holds', 'Checks', ''], body));
}

function uploadForm(msg, onDone) {
  const form = el('form', { class: 'form', autocomplete: 'off' },
    field('Document', select({ name: 'kind' }, [['', 'detect from the file name'], ...Object.entries(KINDS)])),
    field('File without a password', el('input', { type: 'file', name: 'file', required: true, accept: '.pdf,.xlsx,.xls,.csv' })),
    el('div', { class: 'actions' }, el('button', { type: 'submit' }, 'Import')), msg);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    say(msg, 'Reading the document… The local model reads P&Ls and Form 16s, which can take a minute.');
    try {
      const { import: imp } = await postForm('/api/investments/import', new FormData(form));
      say(msg, { failed: `It could not be read: ${imp.error}`, needs_review: 'Read, but a check failed: see below.' }[imp.status] ?? 'Imported.', imp.status === 'committed');
      form.reset();
      await onDone();
    } catch (err) { say(msg, err.message, false); }
  });
  return el('div', {}, muted('Your mutual-fund statement, broker\'s tax P&L and Form 16.'), form);
}
