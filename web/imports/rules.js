// Your categorisation rules: "when the text contains X, use category Y". They run before any model.
import { button, el, field, num, select, table, tableRow } from '../lib/util.js';
import { categorySelect } from './categories.js';

const CONDITIONS = [['narration_contains', 'details contain'], ['counterparty', 'name is'], ['upi_handle', 'UPI handle is'], ['channel', 'channel is']];

/** change(method, path, body, done) sends a change and refreshes the page. */
export function rulesTable(rules, categories, change) {
  const remove = (r) => confirm(`Delete "${r.describe} → ${r.category_name}"? Its ${r.hits} rows are categorised again.`)
    && change('DELETE', `/api/rules/${r.id}`, undefined, 'Rule deleted.');
  return [
    table(['When', 'Category', num('Priority'), num('Rows'), 'Made from', ''], rules.map((r) => tableRow(r.describe, r.category_name, num(String(r.priority)),
      num(String(r.hits)), r.origin === 'fix' ? 'a fix' : 'typed in', button('Delete', () => remove(r), { class: 'quiet' }))),
    'No rules yet. Tick "Make a rule" when you fix a group.'),
    addForm(categories, change)];
}

function addForm(categories, change) {
  const form = el('form', { class: 'form', autocomplete: 'off' },
    field('When', select({ name: 'condition' }, CONDITIONS)),
    field('Text', el('input', { name: 'text', required: true, placeholder: 'e.g. NETFLIX' })),
    field('For', select({ name: 'direction' }, [['', 'debits and credits'], ['debit', 'debits only'], ['credit', 'credits only']])),
    field('Priority (lower runs first)', el('input', { name: 'priority', type: 'number', value: '100', step: '1' })),
    field('Category', categorySelect(categories, null, { name: 'category', required: true })),
    el('div', { class: 'actions' }, el('button', { type: 'submit' }, 'Add rule')));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const d = new FormData(form);
    change('POST', '/api/rules', { [d.get('condition')]: d.get('text'), direction: d.get('direction') || null, priority: Number(d.get('priority')),
      category_id: Number(d.get('category')) }, (r) => `Rule saved: your rules now cover ${r.rules_matched} rows you haven't fixed yourself.`);
  });
  return form;
}
