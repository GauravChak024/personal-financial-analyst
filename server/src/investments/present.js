// Investment data as the browser and the model see it, with a rupee text next to every amount.
import { formatInr } from '../lib/money.js';

const withInr = (row, keys) => Object.fromEntries(Object.entries(row).flatMap(([k, v]) =>
  keys.includes(k) ? [[k, v], [k.replace(/_paise$/, ''), formatInr(v)]] : [[k, v]]));

export function presentImport(imp) {
  if (!imp) return null;
  const { file_hash, meta, ...rest } = imp;
  return { ...rest, warnings: meta?.warnings ?? [] };
}

const LOT_MONEY = ['cost_paise', 'cost_used_paise', 'proceeds_paise', 'expenses_paise', 'gain_paise'];

/** The capital-gains engine's year result for display: lots, set-off, totals per head, all with rupee strings. */
export function presentGains(g) {
  return {
    tax_year: g.tax_year, pack_version: g.pack_version, pack_found: g.pack_found,
    lots: g.lots.filter((l) => !l.error).map((l) => withInr({
      name: l.name, isin: l.isin, folio: l.folio, asset_class: l.asset_class_used ?? l.asset_class, source: l.source,
      buy_date: l.buy_date, sell_date: l.sell_date, units: l.units, term: l.term, head: l.head, section: l.section,
      rate_pct: l.rate_pct, cost_paise: l.cost_paise, cost_used_paise: l.cost_used_paise, proceeds_paise: l.proceeds_paise,
      expenses_paise: l.expenses_paise ?? 0, gain_paise: l.gain_paise, note: l.note, rule: l.rule,
    }, LOT_MONEY)),
    unclassified: g.unclassified,
    by_head: g.buckets.map((b) => withInr(b, ['gains_paise', 'losses_paise', 'net_paise'])),
    set_off: g.set_off.map((s) => withInr(s, ['amount_paise'])),
    carried_forward: withInr(g.carried_forward, ['short_term_paise', 'long_term_paise']),
    taxable_by_head: Object.fromEntries(Object.entries(g.totals_paise).map(([k, v]) => [k, { paise: v, inr: formatInr(v) }])),
    exemption_112a: g.exemption_112a && withInr(g.exemption_112a, ['available_paise', 'used_paise']),
    calc_input: g.calc_input,
    checks: g.checks,
  };
}
