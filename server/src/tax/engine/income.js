// Income by head and the deductions from it. Deductions never reduce gains taxed at special rates.
import { formatInr } from '../../lib/money.js';
import { LET_OUT, SELF_OCCUPIED } from './input.js';
import { pctOf, sum, toPaise } from './money.js';

const HEAD_LABEL = { stcg_111a: 'short-term equity (111A)', ltcg_112a: 'long-term equity (112A)', ltcg_other: 'other long-term (112)' };
const SENIOR = new Set(['60_to_80', '80_plus']);

/** Is a deduction allowed in this regime, and with what limits? → the pack's entry ({} when allowed without limits) or null. */
export function deductionRule(regime, name) {
  if (regime.deductions?.[name]) return regime.deductions[name];
  return regime.deductions_allowed?.includes(name) ? {} : null;
}

/** Where a refused deduction is decided: the regime's allowed list (new) or its deductions table (old). */
const refusedRule = (regime, at) => (regime.deductions_allowed ? `${at}.deductions_allowed` : regime.deductions ? `${at}.deductions` : at);

function salaryIncome(regime, at, s, steps) {
  if (!s.gross && !s.exempt && !s.professional_tax) return 0;
  steps.add('salary_gross', 'Gross salary', s.gross);
  const exempt = regime.exempt_allowances_allowed ? Math.min(s.exempt, s.gross) : 0;
  if (s.exempt) {
    steps.add('salary_exempt', regime.exempt_allowances_allowed ? 'Exempt allowances (section 10)'
      : 'Exempt allowances: not allowed in this regime', -exempt, `${at}.exempt_allowances_allowed`);
  }
  const afterExempt = s.gross - exempt;
  const std = steps.add('standard_deduction', `Standard deduction (up to ${formatInr(toPaise(regime.standard_deduction_salary))})`,
    -Math.min(toPaise(regime.standard_deduction_salary), afterExempt), `${at}.standard_deduction_salary`);
  let pt = 0;
  if (s.professional_tax) {
    pt = regime.professional_tax_allowed ? -Math.min(s.professional_tax, afterExempt + std) : 0;
    steps.add('professional_tax', regime.professional_tax_allowed ? 'Professional tax (section 16(iii))'
      : 'Professional tax: not allowed in this regime', pt, `${at}.professional_tax_allowed`);
  }
  return steps.add('salary_income', 'Income from salary', afterExempt + std + pt);
}

function houseIncome(regime, at, h, steps) {
  if (!h.interest && !h.let_out) return 0;
  const rule = deductionRule(regime, SELF_OCCUPIED);
  const limit = rule?.limit === undefined ? Infinity : toPaise(rule.limit);
  const interest = rule ? Math.min(h.interest, limit) : 0;
  if (h.let_out) steps.add('let_out_income', 'Let-out property income (net of its own deductions)', h.let_out);
  if (h.interest) {
    steps.add('home_loan_interest', rule ? `Home-loan interest, self-occupied (24(b)${limit < Infinity ? `, up to ${formatInr(limit)}` : ''})`
      : 'Home-loan interest, self-occupied: not allowed in this regime', -interest,
      rule ? `${at}.deductions.${SELF_OCCUPIED}` : refusedRule(regime, at));
  }
  let income = h.let_out - interest;
  if (income < 0) {
    const setOff = deductionRule(regime, LET_OUT) ?? {};
    const cap = setOff.loss_set_off_against_other_heads === false ? 0
      : setOff.loss_set_off_against_other_heads_limit !== undefined ? toPaise(setOff.loss_set_off_against_other_heads_limit) : Infinity;
    if (-income > cap) {
      steps.add('house_loss_cap', `House-property loss set off against other income limited to ${formatInr(cap)} (rest carried forward, not modelled)`,
        -income - cap, `${at}.deductions.${LET_OUT}`);
      income = -cap;
    }
  }
  return steps.add('house_income', 'Income from house property', income);
}

function chapterVIA(regime, at, req, normalGti, steps) {
  const amounts = [];
  for (const [name, claimed] of Object.entries(req.deductions)) {
    if (name.startsWith('24(b)')) continue;   // house property, not Chapter VI-A
    const rule = deductionRule(regime, name);
    const path = `${at}.deductions${regime.deductions?.[name] ? `.${name}` : '_allowed'}`;
    if (!rule) {
      steps.add(`deduction:${name}`, `${name}: not allowed in this regime`, 0, refusedRule(regime, at));
      continue;
    }
    let allowed;
    if (typeof claimed === 'object') {          // 80D split into self/family and parents
      const senior = SENIOR.has(req.age_band);
      const selfLimit = toPaise((senior ? rule.self_senior_limit : rule.self_limit) ?? rule.limit ?? Infinity);
      const parentsLimit = toPaise((claimed.parents_senior ? rule.parents_senior_limit : rule.parents_limit) ?? Infinity);
      allowed = Math.min(claimed.self, selfLimit) + Math.min(claimed.parents, parentsLimit);
    } else {
      const senior = SENIOR.has(req.age_band);
      const limit = rule.limit ?? (senior ? rule.self_senior_limit : rule.self_limit);
      allowed = Math.min(claimed, limit === undefined ? Infinity : toPaise(limit));
      // A limit as a share of salary (80CCD: of basic + DA, which we don't have): checked against gross salary.
      if (rule.limit_pct_of_salary !== undefined) allowed = Math.min(allowed, pctOf(req.salary.gross, rule.limit_pct_of_salary));
    }
    const capped = allowed < (typeof claimed === 'object' ? claimed.self + claimed.parents : claimed);
    amounts.push(steps.add(`deduction:${name}`, `${name}${capped ? ' (limited)' : ''}`, -allowed, path));
  }
  const total = -sum(amounts);
  if (total > normalGti) {
    steps.add('deductions_cap', 'Chapter VI-A deductions limited to income at normal rates (not against special-rate gains)', normalGti - total);
    return normalGti;
  }
  return total;
}

/** slabGains: gains taxed like other income. specialGains: the rest. */
export function incomeAndDeductions(regime, at, req, steps) {
  const salary = salaryIncome(regime, at, req.salary, steps);
  const house = houseIncome(regime, at, req.house, steps);
  const o = req.other;
  const other = o.savings_interest + o.deposit_interest + o.dividends + o.other;
  if (other) steps.add('other_income', 'Income from other sources (interest, dividends, other)', other);
  const slabGains = sum(req.gains.filter((g) => g.head === 'stcg_slab').map((g) => g.amount));
  if (slabGains) steps.add('cg_slab', 'Capital gains taxed at slab rates', slabGains);
  const specialGains = req.gains.filter((g) => g.head !== 'stcg_slab');
  for (const g of specialGains) steps.add(`cg:${g.head}`, `Capital gains: ${HEAD_LABEL[g.head] ?? g.head}${g.rate_pct != null ? ` at ${g.rate_pct}%` : ''}`, g.amount);

  let normalGti = salary + house + other + slabGains;
  if (normalGti < 0) {
    steps.add('loss_not_set_off', 'Loss at normal rates beyond the other income (carry-forward not modelled)', -normalGti);
    normalGti = 0;
  }
  const gti = steps.add('gross_total_income', 'Gross total income', normalGti + sum(specialGains.map((g) => g.amount)));
  const deductions = chapterVIA(regime, at, req, normalGti, steps);
  return { normalGti, specialGains, gti, deductions };
}
