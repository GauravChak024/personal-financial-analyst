// The Imports page: upload a statement, see what was read from it, then review categories. Accounts and history below.
import { api, button, el, field, fill, folded, message, muted, postForm, say, table, tableRow, when } from '../lib/util.js';
import { accountsSection } from './accounts.js';
import { categoriseSection } from './categorise.js';
import { outcomeText, reportNodes, statusLabel } from './report.js';
import { decisionNodes } from './decide.js';

const ui = {};

export function init(root) {
  ui.account = el('select', { name: 'account_id', required: true });
  ui.msg = message();
  ui.report = el('section', { 'aria-live': 'polite' });
  ui.history = el('tbody');
  ui.accounts = accountsSection({ onChange: refresh });
  root.append(
    el('div', { class: 'page-head' }, el('h1', {}, 'Imports')),
    muted('Every row is checked against the running balance before anything is saved.'),
    uploadForm(), ui.report,
    categoriseSection(root),
    el('h2', {}, 'Accounts'), ui.accounts.node,
    el('h2', {}, 'Import history'), table(['When', 'Account', 'File', 'Status', 'Rows', 'Check', ''], ui.history));
  refresh();
}

async function refresh() {
  try {
    const [accounts, imports] = await Promise.all([api('GET', '/api/accounts'), api('GET', '/api/imports')]);
    const chosen = ui.account.value;
    fill(ui.account, el('option', { value: '' }, 'Choose an account'),
      ...accounts.map((a) => el('option', { value: a.id }, `${a.nickname} (${a.bank}${a.last4 ? ` …${a.last4}` : ''})`)));
    ui.account.value = chosen;
    ui.accounts.draw(accounts);
    fill(ui.history, ...(imports.length ? imports.map(historyRow) : [tableRow(el('td', { colspan: '7', class: 'muted' }, 'No imports yet.'))]));
  } catch (e) { say(ui.msg, e.message, false); }
}

// ── upload ──
function uploadForm() {
  const submit = el('button', { type: 'submit' }, 'Import');
  const form = el('form', { class: 'form', autocomplete: 'off' },
    field('Account', ui.account),
    field('Statement (CSV, XLS, XLSX or text PDF)', el('input', { name: 'file', type: 'file', required: true, accept: '.csv,.xls,.xlsx,.pdf' })),
    el('div', { class: 'actions' }, submit), ui.msg,
    el('div', { class: 'wide' }, folded('My file has a password', muted('Open it with the password, then save or print it to PDF without one. The CSV or Excel export from net banking works too.'))));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = new FormData(form);
    submit.disabled = true;
    say(ui.msg, 'Reading the file… A layout it hasn\'t seen before can take a minute.');
    try {
      const imp = await postForm('/api/imports', data);
      form.reset();
      say(ui.msg, outcomeText(imp), imp.status === 'committed');
      refresh();
      open(imp.id);
    } catch (err) {
      say(ui.msg, err.message, false);
      if (err.data?.code === 'already_imported' && err.data.import_id) open(err.data.import_id);
    }
    submit.disabled = false;
  });
  return form;
}

// ── one import ──
async function open(id) {
  try {
    drawImport(await api('GET', `/api/imports/${id}`));
    ui.report.scrollIntoView({ block: 'start' });
  } catch (e) { say(ui.msg, e.message, false); }
}

/** notice: what just happened to this import, e.g. after a commit. */
function drawImport(imp, notice = null) {
  const onDone = (changed) => { drawImport(changed, outcomeText(changed)); refresh(); };
  fill(ui.report, el('h2', {}, imp.file_name ?? `Import #${imp.id}`), notice ? el('p', { class: imp.status === 'failed' ? 'bad' : 'ok' }, notice) : null,
    ...reportNodes(imp), ...decisionNodes(imp, onDone));
}

// ── history ──
function historyRow(i) {
  const undone = Boolean(i.undone_at);
  return tableRow(when(i.created_at), i.account_nickname, el('td', { class: 'break' }, i.file_name ?? '—'),
    undone ? el('td', { class: 'muted' }, 'undone') : el('td', {}, statusLabel(i.status)),
    i.status === 'committed' ? `${i.rows_added} new, ${i.rows_duplicate} known` : String(i.rows), checkText(i),
    el('td', {}, el('div', { class: 'actions' }, button(i.status === 'needs_review' ? 'Review' : 'Details', () => open(i.id)),
      i.status === 'committed' && !undone ? button('Undo', () => undo(i), { class: 'quiet' }) : null)));
}

function checkText(i) {
  if (i.status === 'failed') return '—';
  if (i.override_note) return 'overridden';
  const byMethod = { totals: 'statement totals', document_totals: 'totals found in statement', none: 'needs totals' }[i.reconcile_method];
  if (byMethod) return byMethod;
  if (!i.reconcile_ok) return `${i.failing_rows ?? 0} rows failed`;
  return i.status === 'needs_review' ? 'passed; confirm the account' : 'all rows passed';
}

async function undo(i) {
  if (!confirm(`Undo the import of ${i.file_name ?? `#${i.id}`}? Its ${i.rows_added} transactions and any categories you set on them are removed. You can import the file again.`)) return;
  try {
    const r = await api('POST', `/api/imports/${i.id}/undo`, { note: 'undone from the Imports page' });
    say(ui.msg, `Undone: ${r.rows_removed} transactions removed.`, true);
    refresh();
  } catch (e) { say(ui.msg, e.message, false); }
}
