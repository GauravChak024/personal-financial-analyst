// Try a search: the same one the assistant uses, with its scores, so you can see why something was or wasn't found.
import { api, el, field, fill, folded, message, num, say, select, table, tableRow } from '../lib/util.js';

const score = (x, digits = 3) => (typeof x === 'number' ? x.toFixed(digits) : '—');

export function searchBox() {
  const msg = message(), out = el('div');
  const form = el('form', { class: 'form', autocomplete: 'off' },
    field('Question', el('input', { name: 'query', required: true, minlength: '2', maxlength: '500', placeholder: 'e.g. waiting period for pre-existing diseases' }), { class: 'wide' }),
    field('In', select({ name: 'collection' }, [['', 'all documents'], ['personal', 'personal'], ['tax-rules', 'tax rules'], ['web-cache', 'web pages']])),
    field('Tax year', el('input', { name: 'tax_year', placeholder: 'any', pattern: '\\d{4}-\\d{2}' })),
    el('div', { class: 'actions' }, el('button', { type: 'submit' }, 'Search')), msg);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const { query, collection, tax_year: year } = Object.fromEntries(new FormData(form));
    say(msg, 'Searching…');
    try {
      const r = await api('POST', '/api/rag/search', { query, k: 5, ...(collection ? { collections: [collection] } : {}), ...(year ? { tax_year: year } : {}) });
      say(msg, verdict(r), r.found);
      fill(out, r.results.length ? resultsTable(r) : null);
    } catch (err) { say(msg, err.message, false); fill(out); }
  });
  return el('div', {}, form, out);
}

function verdict(r) {
  if (r.note && !r.results.length) return r.note;
  const time = r.timings_ms?.total === undefined ? '' : ` · ${r.timings_ms.total} ms`;
  return `${r.found ? 'Found' : 'Not found: too weak a match, so the assistant would say so'} · best score ${score(r.best_score)}, needs ${score(r.threshold)}` +
    `${r.rewritten_query ? ` · searched again as "${r.rewritten_query}"` : ''}${time}`;
}

function resultsTable(r) {
  return table(['Document', num('Score'), 'Matched text'], r.results.map((x) => {
    const where = [x.section_path, x.page ? `p. ${x.page}` : ''].filter(Boolean).join(' · ');
    const row = tableRow(el('td', {}, x.title, el('div', { class: 'muted small' }, where)), num(score(x.rerank_score)),
      el('td', {}, x.snippet ?? '', folded('The whole section, as the model reads it', el('p', { class: 'quote small' }, x.text ?? ''))));
    if (x.rerank_score < r.threshold) row.className = 'muted';
    return row;
  }));
}
