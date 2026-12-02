// A year's capital gains: classify each sale, net them, set off losses, and check against the statement's totals.
import { taxYearOf } from '../../lib/dates.js';
import { toRupees } from '../engine/money.js';
import { specialRule } from '../engine/special.js';
import { classifyLot } from './classify.js';
import { setOff } from './setoff.js';

export { classifyLot } from './classify.js';
export { fifoLots } from './fifo.js';

const HEADS = ['stcg_111a', 'ltcg_112a', 'stcg_slab', 'ltcg_other'];
const PER_LOT_TOLERANCE_PAISE = 100;   // statements round each lot to the rupee

/** The top slab rate of the pack's default regime: the rate slab-rate gains are assumed to bear when ordering set-off. */
function topSlabRate(pack) {
  const r = Object.values(pack.regimes).find((x) => x.default);
  return Math.max(...(r.slabs ?? r.slabs_by_age.below_60).map((s) => s.rate_pct));
}

function buckets(lots) {
  const map = new Map();
  for (const l of lots) {
    const key = `${l.head}|${l.rate_pct}`;
    const b = map.get(key) ?? { head: l.head, rate_pct: l.rate_pct, term: l.term, gains_paise: 0, losses_paise: 0, net_paise: 0, lots: 0 };
    if (l.gain_paise >= 0) b.gains_paise += l.gain_paise; else b.losses_paise -= l.gain_paise;
    b.net_paise += l.gain_paise;
    b.lots += 1;
    map.set(key, b);
  }
  return [...map.values()];
}

/** Our gains against the statement's. Brokers print totals with or without grandfathering, so either may match. */
export function checkStatementTotals(lots, totals) {
  const tolerance = Math.max(PER_LOT_TOLERANCE_PAISE, lots.length * PER_LOT_TOLERANCE_PAISE);
  return ['stcg', 'ltcg'].filter((k) => totals?.[`${k}_paise`] != null).map((k) => {
    const term = lots.filter((l) => l.term === (k === 'stcg' ? 'short' : 'long'));
    const engine = term.reduce((a, l) => a + l.gain_paise, 0);
    const plain = term.reduce((a, l) => a + l.proceeds_paise - l.cost_paise - (l.expenses_paise ?? 0), 0);
    const stated = totals[`${k}_paise`];
    const basis = Math.abs(engine - stated) <= tolerance ? 'as computed'
      : Math.abs(plain - stated) <= tolerance ? 'before grandfathering' : null;
    return { name: `${k} matches the statement`, ok: basis !== null, basis, engine_paise: engine, statement_paise: stated };
  });
}

/** packFor(date): the approved pack for that day's tax year, or null */
export function capitalGains(packFor, lots, { taxYear, statementTotals = null }) {
  const yearLots = lots.filter((l) => taxYearOf(l.sell_date) === taxYear);
  const pack = packFor(`${Number(taxYear.slice(0, 4)) + 1}-03-31`);
  const classified = yearLots.map((l) => classifyLot(pack, l));
  const good = classified.filter((l) => !l.error);
  const bs = buckets(good);
  const so = pack ? setOff(bs, topSlabRate(pack)) : { gains: [], steps: [], carried_forward: { short_term_paise: 0, long_term_paise: 0 } };

  const totals = Object.fromEntries(HEADS.map((h) => [h, 0]));
  for (const g of so.gains) totals[g.head] += g.after_paise;
  const byRate = so.gains.filter((g) => g.after_paise > 0)
    .map((g) => ({ head: g.head, rate_pct: g.rate_pct, amount: toRupees(g.after_paise) }));
  const twoRates = HEADS.some((h) => new Set(byRate.filter((g) => g.head === h).map((g) => g.rate_pct)).size > 1);
  const calcInput = twoRates ? { by_rate: byRate } : Object.fromEntries(HEADS.map((h) => [h, toRupees(totals[h])]));

  let exemption = null;
  if (pack && totals.ltcg_112a > 0) {
    const r = specialRule(pack, 'ltcg_112a');
    const available = Math.round((r.exemption ?? 0) * 100);
    exemption = { available_paise: available, used_paise: Math.min(available, totals.ltcg_112a), rule: `${r.rule}.exemption`,
      note: 'applied by the tax calculator, not deducted from these totals' };
  }

  return {
    tax_year: taxYear, pack_found: !!pack,
    lots: classified, unclassified: classified.filter((l) => l.error).map((l) => ({ name: l.name, sell_date: l.sell_date, error: l.error })),
    buckets: bs, set_off: so.steps, carried_forward: so.carried_forward,
    totals_paise: totals, calc_input: calcInput, exemption_112a: exemption,
    checks: statementTotals ? checkStatementTotals(good, statementTotals) : [],
  };
}
