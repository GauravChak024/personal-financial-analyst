// The accounts table and the form that adds one.
import { api, button, el, field, fill, folded, message, money, num, say, select, table, tableRow } from '../lib/util.js';

const TYPES = { savings: 'Savings', current: 'Current', credit_card: 'Credit card' };

export function accountsSection({ onChange }) {
  const body = el('tbody'), msg = message();

  async function change(method, path, data, done) {
    try {
      await api(method, path, data);
      say(msg, done, true);
      onChange();
      return true;
    } catch (e) { say(msg, e.message, false); return false; }
  }

  const row = (a) => tableRow(a.nickname, a.bank, TYPES[a.type] ?? a.type, a.last4 ?? '—', num(String(a.txn_count)),
    a.first_date ? `${a.first_date} to ${a.last_date}` : '—', num(money(a.last_balance_paise)),
    button('Delete', () => confirm(`Delete the account "${a.nickname}"?`) && change('DELETE', `/api/accounts/${a.id}`, undefined, 'Account deleted.'), { class: 'quiet' }));

  const form = el('form', { class: 'form', autocomplete: 'off' },
    field('Bank', el('input', { name: 'bank', required: true, maxlength: '40', placeholder: 'HDFC' })),
    field('Type', select({ name: 'type' }, Object.entries(TYPES))),
    field('Nickname', el('input', { name: 'nickname', required: true, maxlength: '60', placeholder: 'HDFC salary' })),
    field('Last 4 digits', el('input', { name: 'last4', inputmode: 'numeric', pattern: '[0-9]{4}', maxlength: '4' })),
    el('div', { class: 'actions' }, el('button', { type: 'submit' }, 'Add account')));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(form));
    if (await change('POST', '/api/accounts', { ...d, last4: d.last4 || null }, 'Account added.')) form.reset();
  });

  const add = folded('Add an account', form);
  return {
    node: el('div', {}, table(['Nickname', 'Bank', 'Type', 'Last 4', num('Transactions'), 'Period', num('Latest balance'), ''], body), msg, add),
    draw(accounts) {
      fill(body, ...(accounts.length ? accounts.map(row) : [tableRow(el('td', { colspan: '8', class: 'muted' }, 'No accounts yet. Add one to import its statements.'))]));
      if (!accounts.length) add.open = true;
    },
  };
}
