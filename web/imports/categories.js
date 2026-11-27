// The category list: add, rename, merge and delete. Also the category picker the queue and the rules use.
import { button, el, field, num, select, table, tableRow } from '../lib/util.js';

const KINDS = ['expense', 'income', 'investment', 'transfer', 'other'];

/** Categories under their group. A group itself can't be picked. */
export function categorySelect(categories, chosen, attrs = {}) {
  const options = (list) => list.map((c) => el('option', { value: c.id, selected: c.id === chosen }, c.name));
  const groups = categories.filter((c) => c.child_count), loose = categories.filter((c) => !c.parent_id && !c.child_count);
  return el('select', { 'aria-label': 'Category', ...attrs }, el('option', { value: '' }, 'Choose…'),
    ...groups.map((g) => el('optgroup', { label: g.name }, ...options(categories.filter((c) => c.parent_id === g.id)))),
    loose.length ? el('optgroup', { label: 'Other' }, ...options(loose)) : null);
}

/** change(method, path, body, done) sends a change and refreshes the page. */
export function categoriesTable(categories, change) {
  return [table(['Category', 'Group', 'Kind', num('Rows'), 'Rename', 'Merge into', ''], categories.map((c) => row(c, categories, change))), addForm(categories, change)];
}

function row(c, categories, change) {
  const path = `/api/categories/${c.id}`;
  const name = el('input', { value: c.name, size: '16', 'aria-label': `New name for ${c.name}` });
  const others = categories.filter((x) => x.id !== c.id && (c.child_count ? !x.parent_id : x.child_count === 0));
  const into = select({ 'aria-label': `Merge ${c.name} into` }, [['', '—'], ...others.map((x) => [x.id, x.name])]);
  const merge = () => into.value && confirm(`Merge "${c.name}" into the selected category? Its rows, rules and fixes move there.`)
    && change('POST', `${path}/merge`, { into_id: Number(into.value) }, 'Merged.');
  const remove = () => confirm(`Delete "${c.name}"?`) && change('DELETE', path, undefined, 'Deleted.');
  const actions = (...nodes) => el('div', { class: 'actions' }, ...nodes);
  return tableRow(c.child_count ? el('strong', {}, c.name) : c.name, c.parent_name, c.kind, num(String(c.txn_count)),
    actions(name, button('Rename', () => change('PUT', path, { name: name.value }, 'Renamed.'))),
    c.system_key ? el('td', { class: 'muted' }, 'built in') : actions(into, button('Merge', merge)),
    c.system_key ? '' : button('Delete', remove, { class: 'quiet' }));
}

function addForm(categories, change) {
  const groups = categories.filter((c) => !c.parent_id && (c.child_count || !c.system_key));
  const form = el('form', { class: 'form', autocomplete: 'off' },
    field('New category', el('input', { name: 'name', required: true, maxlength: '60' })),
    field('Group', select({ name: 'group' }, [['', 'none (top level)'], ...groups.map((c) => [c.id, c.name])])),
    field('Kind', select({ name: 'kind' }, [['', 'same as its group'], ...KINDS.map((k) => [k, k])])),
    el('div', { class: 'actions' }, el('button', { type: 'submit' }, 'Add category')));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const d = new FormData(form);
    change('POST', '/api/categories', { name: d.get('name'), parent_id: Number(d.get('group')) || null, ...(d.get('kind') ? { kind: d.get('kind') } : {}) }, 'Category added.');
  });
  return form;
}
