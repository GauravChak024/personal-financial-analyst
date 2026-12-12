// Which chart fits a tool's result: evidence → { kind, title, labels, series, note }, or null when a chart adds nothing.
// The points are the evidence rows themselves, so a chart can't disagree with the answer.
// Kinds: columns (over time), stacked (parts over time), bars (ranked), lines, pie (only when asked for).
const MAX_BARS = 12;
const MIN_POINTS = 2;

/** Rupees from paise, a number or a display string ("-₹1,23,456.50"); null when it is not money. */
export function rupees(v) {
  if (typeof v !== 'string') return null;
  const m = v.replace(/,/g, '').match(/^([+-]?)₹(\d+(?:\.\d+)?)$/);
  return m ? (m[1] === '-' ? -1 : 1) * Number(m[2]) : null;
}
const paise = (v) => (typeof v === 'number' ? v / 100 : null);
const isMonth = (s) => /^\d{4}-\d{2}$/.test(String(s));
const pretty = (s) => { const t = String(s).replace(/_paise$/, '').replaceAll('_', ' '); return t.charAt(0).toUpperCase() + t.slice(1); };
const series = (name, rows, value) => ({ name, values: rows.map(value) });

/** Ranked bars: the largest first, the tail counted in the note instead of drawn. */
function ranked(title, rows, label, columns, unit = 'items') {
  const shown = rows.slice(0, MAX_BARS);
  return { kind: 'bars', title, labels: shown.map(label), series: columns.map(([name, value]) => series(name, shown, value)),
    note: rows.length > shown.length ? `The ${shown.length} largest of ${rows.length} ${unit}; the table has the rest.` : null };
}
const overYears = (kind, title, rows, columns) => ({ kind, title, labels: rows.map((r) => `Year ${r.year}`),
  series: columns.map(([name, key]) => series(name, rows, (r) => rupees(r[key]))), note: null });

const BUILDERS = {
  spend_summary(r) {
    const what = r.direction === 'in' ? 'Money received' : 'Money spent';
    if (r.group_by === 'month') return { kind: 'columns', title: `${what} per month`, labels: r.rows.map((x) => x.key), series: [series(what, r.rows, (x) => paise(x.amount_paise))], note: null };
    return ranked(`${what} by ${r.group_by}`, r.rows, (x) => x.key, [[what, (x) => paise(x.amount_paise)]], 'rows');
  },
  spending_review(r) {
    const rows = r.rows ?? [];
    const used = rows.filter((x) => x.amount_paise || x.average_paise);
    return ranked(`${r.period} against your average, biggest change first`, used, (x) => x.category,
      [[r.period, (x) => paise(x.amount_paise)], ['Your average', (x) => paise(x.average_paise)]], 'categories');
  },
  subscriptions: (r) => ranked('Monthly cost of recurring payments', r.rows, (x) => x.merchant, [['Per month', (x) => paise(x.monthly_paise)]], 'payments'),
  sip_calc: (r) => growth(r, 'final_value', 'Value at each example return'),
  goal_calc: (r) => growth(r, 'monthly_sip_needed', 'Monthly SIP needed at each example return'),
  deposit_calc: (r) => rates(r, 'maturity_amount', 'Maturity amount at each example rate'),
  loan_calc: (r) => (r.rows[0]?.year ? overYears('stacked', 'What each year\'s payments go to', r.rows, [['Interest', 'interest_paid'], ['Principal', 'principal_paid']])
    : rates(r, 'emi', 'EMI at each example rate')),
  run_sql: fromSql,
};
function growth(r, key, title) {
  return r.rows[0]?.year ? overYears('lines', 'Growth over the years', r.rows, [['Value', 'value'], ['Amount invested', 'invested']]) : rates(r, key, title);
}
function rates(r, key, title) {
  const label = (x) => x.annual_return ?? x.annual_rate;
  if (!r.rows.every((x) => label(x) && rupees(x[key]) !== null)) return null;
  return { kind: 'columns', title, labels: r.rows.map(label), series: [series(pretty(key), r.rows, (x) => rupees(x[key]))], note: null };
}

/** A SQL result: one text column (months stay in order) and one or two *_paise columns. */
function fromSql(r) {
  const columns = r.columns ?? Object.keys(r.rows[0] ?? {});
  const at = (row, c) => (Array.isArray(row) ? row[columns.indexOf(c)] : row[c]);
  const money = columns.filter((c) => c.endsWith('_paise') && r.rows.every((x) => typeof at(x, c) === 'number'));
  const label = columns.find((c) => r.rows.every((x) => isMonth(at(x, c))))
    ?? columns.find((c) => !c.endsWith('_paise') && r.rows.every((x) => typeof at(x, c) === 'string' && rupees(at(x, c)) === null));
  if (!label || !money.length || new Set(r.rows.map((x) => at(x, label))).size !== r.rows.length) return null;
  const cols = money.slice(0, 2).map((c) => [pretty(c), (x) => paise(at(x, c))]);
  const title = `${cols.map(([n]) => n).join(' and ')} by ${pretty(label).toLowerCase()}`;
  if (isMonth(at(r.rows[0], label))) {
    const rows = [...r.rows].sort((a, b) => (at(a, label) < at(b, label) ? -1 : 1));
    return { kind: 'columns', title, labels: rows.map((x) => at(x, label)), series: cols.map(([n, v]) => series(n, rows, v)), note: null };
  }
  const rows = [...r.rows].sort((a, b) => Math.abs(cols[0][1](b)) - Math.abs(cols[0][1](a)));
  return ranked(title, rows, (x) => at(x, label), cols, 'rows');
}

const SLICES = 6;
const wantsPie = (question) => /\b(pie|donut|doughnut)\b/i.test(question ?? '');

/** Ranked bars of one total → a pie: the six largest parts and everything else as "Other", shares in the labels. */
function asPie(spec, result) {
  if (spec.kind !== 'bars' || spec.series.length !== 1) return spec;
  const total = (result.total_paise ?? 0) / 100 || spec.series[0].values.reduce((s, v) => s + v, 0);
  const values = spec.series[0].values.slice(0, SLICES);
  const other = total - values.reduce((s, v) => s + v, 0);
  if (total <= 0 || values.some((v) => v < 0) || other < -0.01) return spec;
  const labels = spec.labels.slice(0, SLICES);
  if (other > 0.01) { labels.push('Other'); values.push(other); }
  return { ...spec, kind: 'pie', labels: labels.map((l, i) => `${l} · ${Math.round((values[i] / total) * 1000) / 10}%`),
    series: [{ name: spec.series[0].name, values }], hasOther: other > 0.01, note: null };
}

export const CHART_TOOLS = new Set(Object.keys(BUILDERS));

/** The chart for one tool result, or null. question: "a pie of…" gets a pie where the rows are parts of one total. */
export function chartFor(tool, result, question = '') {
  if (!BUILDERS[tool] || !result || result.error || !Array.isArray(result.rows) || result.rows.length < MIN_POINTS) return null;
  const spec = BUILDERS[tool](result);
  if (!spec || spec.labels.length < MIN_POINTS) return null;
  if (!spec.series.some((s) => s.values.some((v) => v))) return null;
  return wantsPie(question) && tool === 'spend_summary' ? asPie(spec, result) : spec;
}

/** Does the question ask to see something? Then its chart opens by itself. */
export const wantsChart = (question) => /\b(charts?|graphs?|plots?|pie|visuali[sz]e|visual|diagram|trends?)\b/i.test(question ?? '');
