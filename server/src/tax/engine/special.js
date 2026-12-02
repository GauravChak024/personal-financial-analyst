// Tax on capital gains at special rates, after the yearly exemption and any unused basic exemption.
import { AppError } from '../../lib/errors.js';
import { inForceOn } from '../pack-schema.js';
import { pctOf, sum, toPaise } from './money.js';

export class CalcError extends AppError {
  constructor(message) { super(message, { status: 422, code: 'calc_error' }); }
}

/** Each special head is named after its section. */
const HEAD_SECTION = { stcg_111a: '111A', ltcg_112a: '112A', ltcg_other: '112' };
const kindOf = (head) => (head.startsWith('stcg') ? 'stcg' : 'ltcg');
const touchesYear = (e, period) => e.effective.from <= period.to && (e.effective.to === null || e.effective.to >= period.from);

/** The rate block for a head: the entry matching ratePct (if given) in this year, else the one in force on the year's last day. */
export function specialRule(pack, head, ratePct) {
  const kind = kindOf(head), section = HEAD_SECTION[head];
  const found = pack.capital_gains.map((e, i) => ({ e, i }))
    .filter(({ e }) => e[kind]?.section === section && touchesYear(e, pack.period));
  const hit = ratePct != null ? found.find(({ e }) => e[kind].rate_pct === ratePct)
    : found.find(({ e }) => inForceOn(e, pack.period.to));
  if (!hit) {
    throw new CalcError(`the ${pack.tax_year} rules pack has no capital-gains entry for section ${section}` +
      `${ratePct != null ? ` at ${ratePct}%` : ''}`);
  }
  return { ...hit.e[kind], rule: `capital_gains[${hit.i}].${kind}` };
}

/** gains: [{head, rate_pct?, amount}] at special rates; unusedBasic: paise of basic exemption left after normal income. */
export function specialTax(pack, gains, unusedBasic) {
  const items = gains.map((g) => {
    const r = specialRule(pack, g.head, g.rate_pct);
    return { head: g.head, section: HEAD_SECTION[g.head], rate_pct: r.rate_pct, gross: g.amount, exemption: 0,
      basic_adjusted: 0, rule: r.rule, uses_basic: !!r.uses_unused_basic_exemption };
  }).sort((a, b) => b.rate_pct - a.rate_pct);

  let exemption = 0, exemptionRule = null;
  if (items.some((i) => i.head === 'ltcg_112a')) {
    const r = specialRule(pack, 'ltcg_112a');
    exemption = toPaise(r.exemption ?? 0);
    exemptionRule = `${r.rule}.exemption`;
  }
  let left = exemption;
  for (const i of items.filter((x) => x.head === 'ltcg_112a')) {
    i.exemption = Math.min(left, i.gross);
    left -= i.exemption;
  }
  let basic = unusedBasic;
  for (const i of items.filter((x) => x.uses_basic)) {
    i.basic_adjusted = Math.min(basic, i.gross - i.exemption);
    basic -= i.basic_adjusted;
  }
  for (const i of items) {
    i.taxable = i.gross - i.exemption - i.basic_adjusted;
    i.tax = pctOf(i.taxable, i.rate_pct);
  }
  return { items, tax: sum(items.map((i) => i.tax)), exemption, exemptionRule };
}
