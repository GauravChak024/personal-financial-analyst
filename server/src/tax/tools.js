// The tax engines as chat tools. Every result says it's an estimate and names the rules pack.
import { taxYearOf, todayIst } from '../lib/dates.js';
import { ToolError } from '../lib/errors.js';
import { formatInr } from '../lib/money.js';
import { presentGains } from '../investments/present.js';
import { calc, CalcError, CalcInputError } from './engine/calc.js';
import { sectionLabel } from './deductions.js';
import { assumptions, PAYROLL_DEFAULTS, solveGross, takeHomeAt } from './take-home.js';
import { RulesError } from './rules.js';

const LABEL = 'Estimate from the rules pack, to verify: not tax advice.';
const r2p = (rupees) => Math.round(rupees * 100);
const inr = (rupees) => formatInr(r2p(rupees));

/** One regime's result, compact: totals with rupee strings and the steps as label / amount / rule. */
function regimeView(r, { steps = true } = {}) {
  const keys = ['gross_total_income', 'deductions', 'total_income', 'slab_tax', 'special_tax', 'rebate', 'surcharge', 'cess', 'total_tax', 'tds', 'advance_tax', 'tax_payable_after_tds'];
  return {
    regime: r.regime,
    ...Object.fromEntries(keys.map((k) => [k, inr(r[k])])),
    ...(steps ? { steps: r.steps.map((s) => ({ step: s.label, amount: s.inr, rule: s.rule ?? undefined })) } : {}),
  };
}

const takeHomeMoney = (t) => Object.fromEntries(Object.entries(t).map(([k, v]) => [k, inr(v)]));

/** tax_calc with take-home pay: forward (salary.gross given) or reverse (target monthly in-hand → gross). */
function takeHomeView(pack, version, input, target, given) {
  if (target !== undefined && input.salary?.gross !== undefined) {
    throw new CalcInputError('give either salary.gross or target_take_home_monthly, not both');
  }
  if (target === undefined && input.salary?.gross === undefined) throw new CalcInputError('take-home pay needs salary.gross');
  const payroll = { ...PAYROLL_DEFAULTS, ...Object.fromEntries(Object.entries(given).filter(([, v]) => v !== undefined)) };
  const regimes = input.regime === 'both' || !input.regime ? ['new', 'old'] : [input.regime];
  const rows = regimes.map((regime) => {
    const gross = target !== undefined ? solveGross(pack, input, regime, target, payroll) : input.salary.gross;
    const { result, take_home: t } = takeHomeAt(pack, input, regime, gross, payroll);
    return { regime, ...(target !== undefined ? { gross_salary_needed: inr(gross) } : {}), take_home: takeHomeMoney(t),
      tax: regimeView(result, { steps: false }) };
  });
  return { estimate: true, pack_version: version, label: LABEL, tax_year: pack.tax_year,
    ...(target !== undefined ? { target_take_home_monthly: inr(target), solved_by: 'bisection over the tax engine, to the rupee' } : {}),
    regimes: rows, assumptions: assumptions(payroll, given) };
}

function guard(fn) {
  return (args) => {
    try { return fn(args); } catch (e) {
      if (e instanceof RulesError || e instanceof CalcInputError || e instanceof CalcError) throw new ToolError(e.message);
      throw e;
    }
  };
}

function groupLots(lots, by) {
  const key = by === 'asset' ? (l) => l.asset_class : (l) => l.name ?? l.isin ?? 'unknown';
  const map = new Map();
  for (const l of lots) {
    const g = map.get(key(l)) ?? { key: key(l), lots: 0, gain_paise: 0, heads: new Set() };
    g.lots += 1; g.gain_paise += l.gain_paise; g.heads.add(l.head);
    map.set(key(l), g);
  }
  return [...map.values()].sort((a, b) => b.gain_paise - a.gain_paise)
    .map((g) => ({ key: g.key, lots: g.lots, heads: [...g.heads].join(', '), gain_paise: g.gain_paise, gain: formatInr(g.gain_paise) }));
}

function rulesTopic(pack, topic) {
  const { new: n, old: o } = pack.regimes;
  switch (topic) {
    case 'slabs': return { new: { slabs: n.slabs ?? n.slabs_by_age, standard_deduction_salary: n.standard_deduction_salary },
      old: { slabs_by_age: o.slabs_by_age ?? o.slabs, standard_deduction_salary: o.standard_deduction_salary }, default_regime: n.default ? 'new' : 'old',
      cess_pct: pack.cess.rate_pct, rounding_to_rupees: pack.rounding.total_income_to, sources: [n.source, o.source] };
    case 'rebate': return { new: n.rebate, old: o.rebate, sources: [n.rebate.source, o.rebate.source] };
    case 'surcharge': return { new: { bands: n.surcharge, cap_pct_special: n.surcharge_cap_pct_special, marginal_relief: n.surcharge_marginal_relief },
      old: { bands: o.surcharge, cap_pct_special: o.surcharge_cap_pct_special, marginal_relief: o.surcharge_marginal_relief }, sources: [n.source, o.source] };
    case 'capital_gains': return { rows: pack.capital_gains.map((e) => ({ asset_class: e.asset_class, effective: e.effective,
      long_term_after_months: e.long_term_after_months, short_term: e.stcg, long_term: e.ltcg, grandfathering: e.grandfathering ?? null,
      acquired_on_or_after: e.acquired_on_or_after ?? null, note: e.note ?? null })), sources: pack.capital_gains.map((e) => e.source) };
    case 'deductions': return {
      old: Object.entries(o.deductions ?? {}).map(([name, v]) => ({ name, label: sectionLabel(pack, name.split('_')[0]), ...v })),
      new_allowed: n.deductions_allowed ?? Object.keys(n.deductions ?? {}), sources: [o.source, n.source] };
    case 'sections': return { act: pack.act, sections: pack.sections ?? {} };
    default: throw new ToolError(`unknown topic "${topic}"`);
  }
}

/** rules: rules service; tax: tax service; investments: investments service; now(): clock for the default year. */
export function createTaxToolHandlers({ rules, tax, investments, now = () => Date.now() }) {
  const meta = (version) => ({ estimate: true, pack_version: version, label: LABEL });

  return {
    tax_calc: guard(({ tax_year: year, target_take_home_monthly: target, payroll: given, ...input }) => {
      const { pack, version } = rules.get(year ?? taxYearOf(todayIst(now())));
      if (target !== undefined || given) return takeHomeView(pack, version, input, target, given ?? {});
      const r = calc(pack, input);
      // A salary always comes with its take-home pay (defaults stated), so the model never has to work it out.
      const withPay = (view, regime) => (input.salary?.gross ? { ...view, take_home: takeHomeMoney(takeHomeAt(pack, input, regime,
        input.salary.gross, PAYROLL_DEFAULTS).take_home) } : view);
      const body = r.regime === 'both'
        ? { new: withPay(regimeView(r.new), 'new'), old: withPay(regimeView(r.old), 'old'), lower: r.lower, saving: inr(r.saving) }
        : { result: withPay(regimeView(r), r.regime) };
      return { ...meta(version), tax_year: pack.tax_year, ...body,
        ...(input.salary?.gross ? { take_home_assumptions: assumptions(PAYROLL_DEFAULTS, {}) } : {}) };
    }),

    tax_check: guard(({ year, what_if: changes }) => {
      if (changes?.length) return { ...meta(rules.get(year).version), ...tax.checkWhatIf(year, changes) };
      const c = tax.check(year);
      return {
        ...meta(c.pack_version), tax_year: year, regime: c.regime, regime_reason: c.regime_reason, lower: c.lower,
        saving_with_lower: inr(c.saving_with_lower), total_tax: inr(c.total_tax), paid: inr(c.paid),
        payable: inr(c.payable), refund: inr(c.refund),
        new: regimeView(c.new, { steps: c.regime === 'new' }), old: regimeView(c.old, { steps: c.regime === 'old' }),
        inputs: c.inputs.map((i) => ({ field: i.field, amount: Array.isArray(i.amount) ? i.amount : inr(i.amount), source: i.source.type,
          ...(i.source.txn_ids ? { transactions: i.source.txn_ids.length } : {}) })),
        notes: c.notes,
      };
    }),

    capital_gains: guard(({ year, group_by: by }) => {
      const g = presentGains(investments.capitalGains(year));
      if (!g.pack_found) throw new ToolError(`the ${year} rules pack is not approved yet (Tax page → Rules → Approve)`);
      const rows = by === 'head' ? g.by_head.map((b) => ({ key: b.head, rate_pct: b.rate_pct, term: b.term, lots: b.lots,
        gains: b.gains, losses: b.losses, net: b.net, net_paise: b.net_paise }))
        : groupLots(investments.capitalGains(year).lots.filter((l) => !l.error), by);
      return { ...meta(g.pack_version), tax_year: year, group_by: by, rows,
        taxable_by_head: Object.fromEntries(Object.entries(g.taxable_by_head).map(([k, v]) => [k, v.inr])),
        set_off: g.set_off, carried_forward: g.carried_forward, exemption_112a: g.exemption_112a,
        unclassified: g.unclassified, lot_count: g.lots.length };
    }),

    get_rules: guard(({ year, topic }) => {
      const { pack, version } = rules.get(year);
      const out = rulesTopic(pack, topic);
      const cited = [...new Set(out.sources ?? [])];
      return { ...meta(version), tax_year: year, act: pack.act, topic, ...out,
        sources: cited.map((k) => ({ key: k, ...pack.sources[k] })),
        unverified: pack.unverified ?? [] };   // assumptions the pack's author couldn't confirm in official text
    }),
  };
}
