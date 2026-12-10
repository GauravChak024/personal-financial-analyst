// The sections of a year review and the tools each one calls. Results are trimmed to fit a small model.
import { taxYearPeriod } from '../lib/dates.js';

const MAX_ROWS = 12;

/** The sections of a year review for a tax year like '2025-26'. */
export function sectionsFor(taxYear) {
  const { from, to } = taxYearPeriod(taxYear);
  const s = (key, title, calls) => ({ key, title, calls: calls.map(([tool, args]) => ({ tool, args })) });
  return [
    s('overview', 'Money in and out, month by month', [
      ['spend_summary', { group_by: 'month', from, to }],
      ['spend_summary', { group_by: 'month', from, to, direction: 'in' }]]),
    s('spending', 'Where the money went', [
      ['spend_summary', { group_by: 'category', from, to }],
      ['spend_summary', { group_by: 'merchant', from, to }]]),
    s('income', 'Money received', [['spend_summary', { group_by: 'category', from, to, direction: 'in' }]]),
    s('subscriptions', 'Subscriptions and regular payments', [['subscriptions', {}]]),
    s('anomalies', 'Charges worth a second look', [['anomalies', { from, to }]]),
    s('review', 'The latest month against your usual', [['spending_review', {}]]),
    s('capital_gains', 'Capital gains', [['capital_gains', { year: taxYear }]]),
    s('tax', 'Tax position', [['tax_check', { year: taxYear }]]),
  ];
}

/** A tool result for the writer: rows capped (the totals still cover every row), noise left out. */
export function compact(result) {
  if (!result || typeof result !== 'object') return result;
  const { note: _note, visible: _visible, filters: _filters, ...rest } = result;
  if (Array.isArray(rest.rows) && rest.rows.length > MAX_ROWS) {
    return { ...rest, rows: rest.rows.slice(0, MAX_ROWS), rows_shown: MAX_ROWS, rows_total: rest.rows.length };
  }
  return rest;
}

/** The report's Markdown from finished sections. */
export function assemble(report, sections) {
  const head = `# Year review ${report.tax_year}\n\nEvery figure below comes from the app's own calculations over your ` +
    'statements and tax documents; each section names the evidence behind it. Written by a model, checked by code: a ' +
    'sentence with a figure that isn\'t in the tool output was removed.\n';
  const body = sections.map((sec) => {
    const ev = sec.evidence_ids?.length ? `\n\n_Evidence: ${sec.evidence_ids.join(', ')}_` : '';
    const removed = sec.removed?.length ? `\n\n_Removed by the check: ${sec.removed.map((r) => r.figure).join(', ')}_` : '';
    return `## ${sec.title}\n\n${sec.markdown ?? ''}${ev}${removed}`;
  });
  return [head, ...body].join('\n\n');
}
