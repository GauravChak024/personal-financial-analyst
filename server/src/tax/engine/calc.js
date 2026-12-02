// Income tax for one regime or both. Every rate and limit comes from the rules pack; only the order of steps is code.
// Covers a resident individual, without carried-forward losses or indexation.
import { formatInr } from '../../lib/money.js';
import { incomeAndDeductions } from './income.js';
import { CalcInputError, normaliseInput } from './input.js';
import { pctOf, roundToMultiple, sum, toRupees } from './money.js';
import { rebate87A } from './rebate.js';
import { basicExemption, slabsFor, slabTax } from './slabs.js';
import { CalcError, specialTax } from './special.js';
import { createSteps } from './steps.js';
import { surcharge } from './surcharge.js';

export { CalcError, CalcInputError };

/** Slab tax, special-rate tax and the 87A rebate for one split of income (normal paise + special gains). */
function taxBeforeSurcharge(ctx, normal, special) {
  const slab = slabTax(normal, ctx.slabs);
  const unusedBasic = Math.max(0, basicExemption(ctx.slabs) - normal);
  const sp = specialTax(ctx.pack, special, unusedBasic);
  const ti = normal + sum(special.map((g) => g.amount));
  const rebate = rebate87A(ctx.regime.rebate, ti, slab.tax, sp.items);
  const dividendTax = slab.tax - slabTax(normal - Math.min(ctx.dividends, normal), ctx.slabs).tax;
  return { ti, normal, slab, special: sp, rebate, dividendTax, tax: slab.tax + sp.tax - rebate.rebate - rebate.relief };
}

/** Reduce an income split by `by` paise: normal income first, then special gains, lowest rate first. */
function reduceSplit(ctx, normal, special, by) {
  const fromNormal = Math.min(normal, by);
  let left = by - fromNormal;
  const rates = new Map(special.map((g) => [g, specialRateOf(ctx, g)]));
  const reduced = [...special].sort((a, b) => rates.get(a) - rates.get(b)).map((g) => {
    const take = Math.min(left, g.amount);
    left -= take;
    return { ...g, amount: g.amount - take };
  });
  return [normal - fromNormal, reduced];
}
const specialRateOf = (ctx, g) => g.rate_pct ?? specialTax(ctx.pack, [g], 0).items[0].rate_pct;

function recordTaxSteps(steps, base, at, slabsPath, regime) {
  for (const b of base.slab.bands) {
    steps.add('slab', `Slab ${formatInr(b.from)} – ${b.upto === null ? 'above' : formatInr(b.upto)} at ${b.rate_pct}% on ${formatInr(b.taxable)}`,
      b.tax, slabsPath);
  }
  steps.add('slab_tax', 'Tax at slab rates', base.slab.tax, slabsPath);
  for (const i of base.special.items) {
    const notes = [i.exemption && `exemption ${formatInr(i.exemption)}`, i.basic_adjusted && `unused basic exemption ${formatInr(i.basic_adjusted)}`]
      .filter(Boolean).join(', ');
    steps.add(`special:${i.head}`, `Section ${i.section} at ${i.rate_pct}% on ${formatInr(i.taxable)}${notes ? ` (after ${notes})` : ''}`,
      i.tax, i.rule);
  }
  if (base.special.exemption) steps.add('exemption_112a', 'Section 112A exemption for the year', base.special.exemption, base.special.exemptionRule);
  if (base.rebate.rebate) steps.add('rebate_87a', `Rebate under section ${regime.rebate.section}`, -base.rebate.rebate, `${at}.rebate`);
  if (base.rebate.relief) steps.add('marginal_relief_87a', 'Marginal relief on the rebate', -base.rebate.relief, `${at}.rebate.marginal_relief`);
  steps.add('tax_after_rebate', 'Income tax after rebate', base.tax);
}

function calcRegime(pack, name, req) {
  const regime = pack.regimes[name];
  const at = `regimes.${name}`;
  const steps = createSteps();
  const slabs = slabsFor(regime, req.age_band);
  const slabsPath = regime.slabs ? `${at}.slabs` : `${at}.slabs_by_age.${req.age_band}`;
  const ctx = { pack, regime, slabs, dividends: req.other.dividends };

  const inc = incomeAndDeductions(regime, at, req, steps);
  const exact = inc.gti - inc.deductions;
  const ti = steps.add('total_income', `Total income (rounded to the nearest ₹${pack.rounding.total_income_to})`,
    roundToMultiple(exact, pack.rounding.total_income_to), 'rounding.total_income_to');
  let normal = inc.normalGti - inc.deductions + (ti - exact);
  let special = inc.specialGains;
  if (normal < 0) [normal, special] = reduceSplit(ctx, 0, special, -normal);
  steps.add('normal_income', 'Income at normal (slab) rates', normal);

  const base = taxBeforeSurcharge(ctx, normal, special);
  recordTaxSteps(steps, base, at, slabsPath, regime);
  const sc = surcharge(regime, at, base, (t) => taxBeforeSurcharge(ctx, ...reduceSplit(ctx, normal, special, base.ti - t)));
  if (sc.amount) {
    steps.add('surcharge', `Surcharge at ${sc.rate_pct}% (income above ${formatInr(sc.threshold)}; ${regime.surcharge_cap_pct_special}% cap on special-rate tax)`,
      sc.amount, sc.rule);
    if (sc.relief) steps.add('surcharge_relief', 'Marginal relief on surcharge', -sc.relief, `${at}.surcharge_marginal_relief`);
  }
  const scNet = sc.amount - sc.relief;
  const cess = steps.add('cess', `Health and education cess at ${pack.cess.rate_pct}%`, pctOf(base.tax + scNet, pack.cess.rate_pct), 'cess');
  const total = steps.add('total_tax', `Total tax (rounded to the nearest ₹${pack.rounding.tax_to})`,
    roundToMultiple(base.tax + scNet + cess, pack.rounding.tax_to), 'rounding.tax_to');
  if (req.tds) steps.add('tds', 'Less TDS', -req.tds);
  if (req.advance_tax) steps.add('advance_tax', 'Less advance / self-assessment tax', -req.advance_tax);
  const payable = steps.add('payable', total - req.tds - req.advance_tax >= 0 ? 'Tax payable' : 'Refund due',
    total - req.tds - req.advance_tax);

  return {
    tax_year: pack.tax_year, regime: name, age_band: req.age_band,
    gross_total_income: toRupees(inc.gti), deductions: toRupees(inc.deductions),
    total_income: toRupees(ti), normal_income: toRupees(normal),
    slab_tax: toRupees(base.slab.tax), special_tax: toRupees(base.special.tax),
    // As the ITR shows it: the 87A rebate includes its marginal relief; marginal_relief_87a is that part of it.
    rebate: toRupees(base.rebate.rebate + base.rebate.relief), marginal_relief_87a: toRupees(base.rebate.relief),
    surcharge: toRupees(scNet), surcharge_relief: toRupees(sc.relief), cess: toRupees(cess),
    total_tax: toRupees(total), tds: toRupees(req.tds), advance_tax: toRupees(req.advance_tax),
    tax_payable_after_tds: toRupees(payable),
    steps: steps.list.map(({ amount_paise, ...s }) => ({ ...s, amount: toRupees(amount_paise), inr: formatInr(amount_paise) })),
  };
}

const defaultRegime = (pack) => Object.entries(pack.regimes).find(([, r]) => r.default)[0];

/** Tax for input.regime ('new' | 'old', default: the pack's default) or 'both' (with which is lower and by how much). */
export function calc(pack, input) {
  const req = normaliseInput(input);
  const which = req.regime ?? defaultRegime(pack);
  if (which !== 'both') return calcRegime(pack, which, req);
  const both = { new: calcRegime(pack, 'new', req), old: calcRegime(pack, 'old', req) };
  const diff = both.new.total_tax - both.old.total_tax;
  const lower = diff === 0 ? defaultRegime(pack) : diff < 0 ? 'new' : 'old';
  return { tax_year: pack.tax_year, regime: 'both', ...both, lower, saving: Math.abs(diff) };
}
