// The shape of a rules pack, and the checks a schema can't express. Returns readable problems, never throws.
import { taxYearPeriod } from '../lib/dates.js';
import * as z from 'zod';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'a date as YYYY-MM-DD');
const rupees = z.number().int().min(0);
const pct = z.number().min(0).max(100);
const sourceKey = z.string().min(1);

/** The calc heads that are taxed at special rates; rebate.not_against may name any of them. */
export const SPECIAL_HEADS = ['stcg_111a', 'ltcg_112a', 'ltcg_other'];
export const CG_HEADS = ['stcg_111a', 'ltcg_112a', 'stcg_slab', 'ltcg_other'];
export const ASSET_CLASSES = ['listed_equity', 'equity_mf', 'specified_mf', 'debt_mf_other', 'listed_bond',
  'unlisted', 'gold', 'property', 'other'];
export const AGE_BANDS = ['below_60', '60_to_80', '80_plus'];

const slab = z.object({ upto: rupees.nullable(), rate_pct: pct });
const slabs = z.array(slab).min(1);

const regime = z.looseObject({
  section: z.string().nullable(),
  default: z.boolean().optional(),
  slabs: slabs.optional(),
  slabs_by_age: z.object(Object.fromEntries(AGE_BANDS.map((a) => [a, slabs]))).optional(),
  standard_deduction_salary: rupees,
  professional_tax_allowed: z.boolean(),
  exempt_allowances_allowed: z.boolean(),
  rebate: z.looseObject({
    section: z.string(),
    max_total_income: rupees,
    max_rebate: rupees,
    marginal_relief: z.boolean(),
    not_against: z.array(z.enum(SPECIAL_HEADS)),
    source: sourceKey,
  }),
  surcharge: z.array(z.object({ above: rupees, rate_pct: pct })),
  surcharge_cap_pct_special: pct,
  surcharge_marginal_relief: z.boolean(),
  surcharge_special_incomes: z.array(z.enum([...SPECIAL_HEADS, 'dividends'])).optional(),
  deductions_allowed: z.array(z.string()).optional(),
  deductions: z.record(z.string(), z.looseObject({
    limit: rupees.optional(),
    self_limit: rupees.optional(), self_senior_limit: rupees.optional(),
    parents_limit: rupees.optional(), parents_senior_limit: rupees.optional(),
    for_age_bands: z.array(z.enum(AGE_BANDS)).optional(),
  })).optional(),
  source: sourceKey,
});

const gainRule = z.looseObject({
  section: z.string().nullable(),
  rate_pct: pct.nullable(),                       // null = taxed at the slab rates
  exemption: rupees.optional(),
  uses_unused_basic_exemption: z.boolean().optional(),
});

const cgEntry = z.looseObject({
  asset_class: z.enum(ASSET_CLASSES),
  effective: z.object({ from: date, to: date.nullable() }),
  long_term_after_months: z.number().int().positive().nullable(),   // null = always short term (e.g. specified MF)
  acquired_on_or_after: date.optional(),           // e.g. specified MF: units bought on/after 2023-04-01
  stcg: gainRule,
  ltcg: gainRule.nullable(),
  grandfathering: z.object({ acquired_before: date, fmv_date: date }).optional(),
  source: sourceKey,
});

const packSchema = z.looseObject({
  tax_year: z.string().regex(/^\d{4}-\d{2}$/, 'like 2025-26'),
  act: z.string(),
  period: z.object({ from: date, to: date }),
  sources: z.record(z.string(), z.looseObject({ title: z.string(), url: z.string().url(), verified_on: date })),
  rounding: z.object({ total_income_to: z.number().int().positive(), tax_to: z.number().int().positive(), source: sourceKey }),
  cess: z.object({ rate_pct: pct, source: sourceKey }),
  regimes: z.object({ new: regime, old: regime }),
  capital_gains: z.array(cgEntry),
  sections: z.record(z.string(), z.record(z.string(), z.string())).optional(),
  tests: z.array(z.looseObject({ name: z.string().min(1), input: z.record(z.string(), z.unknown()),
    expected: z.record(z.string(), z.unknown()), source: sourceKey.optional() })),
});

/** Is this rule entry in force on a day? */
export const inForceOn = (entry, day) => entry.effective.from <= day && (entry.effective.to === null || entry.effective.to >= day);

/** Every "source" value anywhere in the pack, with its path. */
function sourceRefs(node, path = []) {
  if (Array.isArray(node)) return node.flatMap((v, i) => sourceRefs(v, [...path, i]));
  if (!node || typeof node !== 'object') return [];
  return Object.entries(node).flatMap(([k, v]) =>
    k === 'source' && typeof v === 'string' ? [{ path: [...path, k].join('.'), key: v }] : sourceRefs(v, [...path, k]));
}

function checkSlabs(list, path, problems) {
  list.forEach((s, i) => {
    const last = i === list.length - 1;
    if (last && s.upto !== null) problems.push(`${path}: the last slab must have upto null (no limit)`);
    if (!last && s.upto === null) problems.push(`${path}[${i}]: only the last slab may have upto null`);
    if (i > 0 && s.upto !== null && list[i - 1].upto !== null && s.upto <= list[i - 1].upto) {
      problems.push(`${path}[${i}]: slabs must ascend (${s.upto} after ${list[i - 1].upto})`);
    }
  });
}

const overlaps = (a, b) => a.from <= (b.to ?? '9999-12-31') && b.from <= (a.to ?? '9999-12-31');

/** Cross-field checks on a pack that already matches the schema. */
function crossChecks(pack, expectedYear) {
  const problems = [];
  if (expectedYear && pack.tax_year !== expectedYear) problems.push(`tax_year ${pack.tax_year} doesn't match the file name ${expectedYear}`);
  const period = taxYearPeriod(pack.tax_year);
  if (pack.period.from !== period.from || pack.period.to !== period.to) {
    problems.push(`period must be ${period.from} to ${period.to} for tax year ${pack.tax_year}`);
  }
  for (const ref of sourceRefs(pack)) {
    if (!ref.path.startsWith('sources.') && !pack.sources[ref.key]) problems.push(`${ref.path}: unknown source "${ref.key}"`);
  }
  const defaults = Object.entries(pack.regimes).filter(([, r]) => r.default).map(([k]) => k);
  if (defaults.length !== 1) problems.push(`exactly one regime must have default: true (found ${defaults.length})`);
  for (const [name, r] of Object.entries(pack.regimes)) {
    const at = `regimes.${name}`;
    if (!r.slabs && !r.slabs_by_age) problems.push(`${at}: needs slabs or slabs_by_age`);
    if (r.slabs) checkSlabs(r.slabs, `${at}.slabs`, problems);
    for (const [age, list] of Object.entries(r.slabs_by_age ?? {})) checkSlabs(list, `${at}.slabs_by_age.${age}`, problems);
    r.surcharge.forEach((s, i) => {
      if (i > 0 && s.above <= r.surcharge[i - 1].above) problems.push(`${at}.surcharge[${i}]: bands must ascend`);
    });
  }
  const byClass = new Map();
  pack.capital_gains.forEach((e, i) => {
    const at = `capital_gains[${i}]`;
    if (e.effective.to && e.effective.to < e.effective.from) problems.push(`${at}.effective: to is before from`);
    if (e.long_term_after_months !== null && !e.ltcg) problems.push(`${at}: long_term_after_months is set but ltcg is null`);
    const key = `${e.asset_class}|${e.acquired_on_or_after ?? ''}`;
    for (const j of byClass.get(key) ?? []) {
      if (overlaps(e.effective, pack.capital_gains[j].effective)) {
        problems.push(`${at}: effective range overlaps capital_gains[${j}] for ${e.asset_class}`);
      }
    }
    byClass.set(key, [...(byClass.get(key) ?? []), i]);
  });
  return problems;
}

/** → { ok: true, pack } or { ok: false, problems } */
export function validatePack(json, expectedYear = null) {
  const parsed = packSchema.safeParse(json);
  if (!parsed.success) {
    return { ok: false, problems: parsed.error.issues.map((i) => `${i.path.join('.') || 'pack'}: ${i.message}`) };
  }
  const problems = crossChecks(parsed.data, expectedYear);
  return problems.length ? { ok: false, problems } : { ok: true, pack: parsed.data };
}
