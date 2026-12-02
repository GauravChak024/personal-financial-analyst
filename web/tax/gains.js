// The year's capital gains: taxable totals per head, then every sale.
import { api, el, fill, folded, muted, num, table, tableRow } from '../lib/util.js';

const HEADS = { stcg_111a: 'Short-term equity', ltcg_112a: 'Long-term equity', stcg_slab: 'Short-term, at your slab', ltcg_other: 'Other long-term' };
const headName = (head) => HEADS[head] ?? head.replaceAll('_', ' ');

export async function gainsSection(root, year) {
  try {
    fill(root, ...nodes(await api('GET', `/api/capital-gains?year=${year}`), year));
  } catch (e) { fill(root, el('p', { class: 'bad' }, e.message)); }
}

function nodes(g, year) {
  const bad = (text) => el('p', { class: 'bad' }, text);
  const pending = g.pack_found ? null : bad(`Approve the ${year} rules first: they decide how a sale is taxed.`);
  if (!g.lots.length) return [pending, muted('No sales in this tax year.')];
  return [pending,
    el('div', { class: 'cards' }, ...Object.entries(g.taxable_by_head).map(([head, v]) =>
      el('div', { class: 'card' }, el('span', { class: 'label' }, headName(head)), el('span', { class: 'value' }, v.inr)))),
    g.exemption_112a ? muted(`The long-term equity exemption of up to ${g.exemption_112a.available} is applied in the tax check.`) : null,
    g.set_off.length ? muted(`Losses set off: ${g.set_off.map((s) => `${s.loss.replaceAll('_', ' ')} ${s.amount} against ${headName(s.against)}`).join('; ')}`) : null,
    ...g.unclassified.map((u) => bad(`${u.name ?? 'A sale'} on ${u.sell_date}: ${u.error}`)),
    folded(`Every sale (${g.lots.length})`, table(['Sold', 'Bought', 'Name', num('Units'), 'Taxed as', num('Cost'), num('Sale value'), num('Gain'), 'Note'],
      g.lots.map((l) => tableRow(el('td', { class: 'nowrap' }, l.sell_date), el('td', { class: 'nowrap' }, l.buy_date), l.name ?? l.isin, num(String(l.units)),
        `${headName(l.head)}${l.rate_pct === null ? '' : ` at ${l.rate_pct}%`}`, num(l.cost_used), num(l.proceeds),
        el('td', { class: l.gain_paise < 0 ? 'num bad' : 'num' }, l.gain), el('td', { class: 'muted' }, l.note ?? '')))))];
}
