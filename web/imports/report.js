// What one import read: the totals, the balance check, and the rows that failed or were skipped.
import { el, folded, modelName, money, num, plural, table, tableRow, when } from '../lib/util.js';

const STATUS = { committed: ['saved', 'ok'], needs_review: ['needs review', 'bad'], failed: ['failed', 'bad'], discarded: ['discarded', 'muted'] };

export function statusLabel(status) {
  const [text, cls] = STATUS[status] ?? [status, 'muted'];
  return el('span', { class: cls }, text);
}

export function outcomeText(imp) {
  if (imp.status === 'committed') return `Imported: ${imp.rows_added} new rows, ${imp.rows_duplicate} already there.`;
  if (imp.status === 'needs_review') return 'Read, but nothing is saved until you check it below.';
  return imp.status === 'discarded' ? 'Discarded.' : `The import failed: ${imp.error}`;
}

export function reportNodes(imp) {
  const rep = imp.report ?? {};
  const bad = (text) => el('p', { class: 'bad' }, text);
  return [
    el('p', {}, `${imp.account_nickname} · `, statusLabel(imp.status), imp.committed_at ? ` · ${when(imp.committed_at)}` : ''),
    imp.error ? bad(imp.error) : null,
    imp.override_note ? el('p', {}, `Saved with your note: ${imp.override_note}`) : null,
    ...(rep.warnings ?? []).map((w) => (rep.account_mismatch ? bad(`Warning: ${w}`) : el('p', { class: 'muted' }, `Note: ${w}`))),
    ...(rep.parse ? rowsRead(imp, rep) : []),
    ...layout(rep),
  ];
}

function rowsRead(imp, { parse, reconcile: check = {}, totals, dedupe, order, preview }) {
  const { errors = [], skipped_rows: skipped = [] } = parse;
  return [
    el('ul', {},
      el('li', {}, `${plural(parse.transactions, 'transaction')} read` + (parse.continuation ? `, ${parse.continuation} wrapped lines joined` : '') +
        (parse.skipped ? `, ${parse.skipped} other rows skipped` : '') + (order === 'newest_first' ? ' (newest first in the file)' : '')),
      el('li', {}, imp.status === 'committed' ? `${imp.rows_added} new, ${imp.rows_duplicate} already in the database`
        : `${dedupe?.new ?? 0} would be new, ${dedupe?.duplicate ?? 0} already in the database`),
      el('li', {}, `Debits ${money(totals.debits_paise)} · credits ${money(totals.credits_paise)} · ${totals.first_date ?? '?'} to ${totals.last_date ?? '?'}`),
      el('li', { class: check.ok ? 'ok' : 'bad' }, checkText(check, imp.status))),
    check.hint ? el('p', { class: 'bad' }, check.hint) : null,
    ...(check.failing?.length ? [el('h3', {}, 'Rows that failed the check'), failingTable(check.failing)] : []),
    errors.length ? folded(`Rows that couldn't be read (${errors.length})`,
      table(['Line', 'Reason', 'Cells'], errors.map((e) => tableRow(String(e.line), e.reason, cells(e.cells))))) : null,
    skipped.length ? folded(`Skipped rows (${parse.skipped})`, table(['Line', 'Cells'], skipped.map((s) => tableRow(String(s.line), cells(s.cells))))) : null,
    preview?.length ? folded('First rows as read', table(['Line', 'Date', 'Details', num('Amount'), num('Balance'), 'Channel', 'Who'],
      preview.map((t) => tableRow(String(t.line), t.date, t.narration, num(money(t.amount_paise)), num(money(t.balance_paise)), t.channel, t.counterparty ?? '—')))) : null,
  ];
}

const cells = (list) => (list ?? []).map((c) => c ?? '').join(' | ');

function checkText(c, status) {
  if (c.method === 'totals') return 'Passed: the rows match the statement totals.';
  if (c.method === 'document_totals') return `Passed: the totals of all ${c.checked} rows appear in the statement's own summary.`;
  if (c.method === 'none') return 'Not checked yet: this file has no running balance. Enter the statement totals to check it.';
  if (c.ok) return `Passed: all ${c.checked} rows after the first follow from the previous balance.`;
  const failed = `Failed: ${plural(c.failing_total ?? c.failing?.length ?? 0, 'row')} did not follow from the previous balance`;
  return { committed: `${failed}. Saved anyway, with your note.`, discarded: `${failed}. Discarded.` }[status] ?? `${failed}. Nothing is saved until you decide.`;
}

function failingTable(rows) {
  const amount = (paise) => num(paise === undefined ? '' : money(paise));
  return table(['Line', 'Date', 'Details', num('Amount'), num('Balance shown'), num('Expected'), num('Difference'), 'Reason'],
    rows.map((f) => tableRow(f.page ? `${f.line} (p${f.page})` : String(f.line), f.date, f.narration, amount(f.amount_paise), amount(f.balance_paise),
      amount(f.expected_balance_paise), amount(f.diff_paise), f.reason)));
}

/** How the columns were understood: a layout used before, or one the model worked out from a masked sample. */
function layout({ profile, profile_source: source, llm, masked_sample: sample }) {
  if (!profile && !sample?.length) return [];
  const how = source === 'verified' ? 'Known layout, reused without the model.'
    : llm ? `Worked out by ${modelName(llm.model ?? 'the model')} from the masked sample in ${(llm.ms / 1000).toFixed(1)} s.` : 'Worked out by the model.';
  return [folded('How the columns were read', el('p', { class: 'muted' }, how),
    profile ? el('pre', { class: 'mono' }, JSON.stringify(profile, null, 2)) : null,
    ...(sample?.length ? [el('h3', {}, 'Masked sample the model saw'), sampleTable(sample)] : []))];
}

function sampleTable(rows) {
  const width = Math.max(...rows.map((r) => r.length));
  return table(Array.from({ length: width }, (_, i) => `col ${i + 1}`), rows.map((r) => tableRow(...r)));
}
