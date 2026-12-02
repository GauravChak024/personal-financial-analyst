// One sale: short or long term, its section and rate, grandfathered cost and gain, by the rules of its sale date.
import { addMonths } from '../../lib/dates.js';
import { inForceOn } from '../pack-schema.js';

const acquiredOk = (e, buyDate) => !e.acquired_on_or_after || buyDate >= e.acquired_on_or_after;

/** specified_mf units bought before the entry's acquired_on_or_after are debt_mf_other (pack-driven cut-off). */
function assetClassFor(pack, lot) {
  if (lot.asset_class !== 'specified_mf') return lot.asset_class;
  const spec = pack.capital_gains.find((e) => e.asset_class === 'specified_mf' && inForceOn(e, lot.sell_date) && e.acquired_on_or_after);
  return spec && lot.buy_date < spec.acquired_on_or_after ? 'debt_mf_other' : 'specified_mf';
}

function headOf(term, block) {
  if (term === 'short') {
    if (block.section === '111A') return 'stcg_111a';
    return block.rate_pct === null ? 'stcg_slab' : null;
  }
  if (block.section === '112A') return 'ltcg_112a';
  return block.rate_pct === null ? null : 'ltcg_other';
}

/** → the lot with its term, head, rate and gain, or { error } when the pack can't classify it */
export function classifyLot(pack, lot) {
  if (lot.sell_date < lot.buy_date) return { ...lot, error: 'sold before it was bought' };
  if (!pack) return { ...lot, error: `no approved rules pack for the tax year of ${lot.sell_date}` };
  const assetClass = assetClassFor(pack, lot);
  const idx = pack.capital_gains.findIndex((e) => e.asset_class === assetClass && inForceOn(e, lot.sell_date) && acquiredOk(e, lot.buy_date));
  if (idx < 0) return { ...lot, error: `the ${pack.tax_year} pack has no capital-gains entry for ${assetClass} sold on ${lot.sell_date}` };
  const entry = pack.capital_gains[idx];

  const long = entry.long_term_after_months !== null && lot.sell_date > addMonths(lot.buy_date, entry.long_term_after_months);
  const term = long ? 'long' : 'short';
  const block = long ? entry.ltcg : entry.stcg;
  const head = headOf(term, block);
  if (!head) return { ...lot, error: `unsupported rate rule for ${assetClass} (${term} term)` };
  // Indexed cost needs the cost inflation index, which the pack doesn't carry: flagged for review, never guessed.
  if (block.indexation === true) {
    return { ...lot, error: `${assetClass} sold on ${lot.sell_date} is taxed with indexation (section ${block.section} at ${block.rate_pct}%): not computed, review it by hand` };
  }

  const notes = [];
  let cost = lot.cost_paise;
  const gf = entry.grandfathering;
  if (gf && long && lot.buy_date < gf.acquired_before) {
    if (lot.fmv_2018_paise == null) notes.push(`bought before ${gf.acquired_before}: FMV on ${gf.fmv_date} unknown, actual cost used`);
    else {
      cost = Math.max(lot.cost_paise, Math.min(lot.fmv_2018_paise, lot.proceeds_paise));
      if (cost !== lot.cost_paise) notes.push(`grandfathered: cost raised to the FMV on ${gf.fmv_date}`);
    }
  }
  if (entry.note) notes.push(entry.note);

  return {
    ...lot, asset_class_used: assetClass, term, head, section: block.section, rate_pct: block.rate_pct,
    cost_used_paise: cost, gain_paise: lot.proceeds_paise - cost - (lot.expenses_paise ?? 0),
    rule: `capital_gains[${idx}].${long ? 'ltcg' : 'stcg'}`, note: notes.join('; ') || null,
  };
}
