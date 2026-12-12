// The evidence panel: what one tool call was asked, its totals, every row it returned and the SQL it ran.
import { api, button, el, fill, folded, muted, plural, table, tableRow } from '../lib/util.js';
import { chartFigure } from '../lib/charts.js';
import { chartFor } from '../lib/chart-specs.js';
import { toolLabel } from './stream.js';

const MAX_ROWS = 500;
const NOT_FACTS = new Set(['rows', 'columns', 'sql', 'evidence_id', 'filters', 'visible', 'error']);
const words = (key) => key.replaceAll('_', ' ');

/** An amount often comes both as paise and as text: then only the text is worth showing. */
const isTwin = (key, keys) => key.endsWith('_paise') && keys.includes(key.slice(0, -6));

/** The single values of a result. */
const facts = (result) => Object.entries(result).filter(([k, v]) => !NOT_FACTS.has(k) && v !== null && typeof v !== 'object'
  && !isTwin(k, Object.keys(result)));

const cellText = (v) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

function rowsTable({ rows, columns }) {
  if (!Array.isArray(rows) || !rows.length) return muted('No rows.');
  const all = Array.isArray(columns) ? columns : Object.keys(rows[0]);
  const keys = all.filter((k) => !isTwin(k, all));
  const values = (r) => keys.map((k) => cellText(Array.isArray(r) ? r[all.indexOf(k)] : r[k]));
  return table(keys.map(words), rows.slice(0, MAX_ROWS).map((r) => tableRow(...values(r))));
}

export async function showEvidence(panel, id, onClose) {
  const head = (title) => el('div', { class: 'side-head' }, el('h2', {}, title), button('Close', onClose));
  panel.hidden = false;
  fill(panel, head('Evidence'), muted('Loading…'));
  try {
    const ev = await api('GET', `/api/evidence/${encodeURIComponent(id)}`);
    const result = ev.result ?? {}, single = facts(result), chart = chartFor(ev.tool, result);
    fill(panel, head(toolLabel(ev.tool)),
      muted([ev.tool, plural(ev.row_count ?? 0, 'row'), ev.ms === null ? '' : `${ev.ms} ms`].filter(Boolean).join(' · ')),
      result.error ? el('p', { class: 'bad' }, result.error) : null,
      single.length ? el('dl', { class: 'facts' }, ...single.flatMap(([k, v]) => [el('dt', {}, words(k)), el('dd', {}, String(v))])) : null,
      chart ? chartFigure(chart) : null,
      el('h3', {}, 'Rows'), rowsTable(result), result.rows?.length > MAX_ROWS ? muted(`The first ${MAX_ROWS} rows.`) : null,
      ev.sql ? folded('SQL as run', el('pre', { class: 'mono' }, ev.sql)) : null,
      folded('What the model asked for', el('pre', { class: 'mono' }, JSON.stringify(ev.args, null, 2))));
  } catch (e) {
    fill(panel, head('Evidence'), el('p', { class: 'bad' }, `Not available: ${e.message}`));
  }
}
