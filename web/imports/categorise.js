// Categories for what was imported: the status line, the review queue, and the rules, models and categories behind it.
import { api, button, el, field, fill, folded, message, muted, plural, say, table, tableRow } from '../lib/util.js';
import { categoriesTable } from './categories.js';
import { queueTable } from './queue.js';
import { rulesTable } from './rules.js';

const POLL_MS = 4000;
const ui = {};
let seenRun = null;

export function categoriseSection(root) {
  ui.status = muted();
  ui.msg = message();
  ui.title = el('h2', {}, 'Review categories');
  for (const name of ['queue', 'rules', 'models', 'categories']) ui[name] = el('div');
  refresh();
  setInterval(() => { if (!root.hidden && document.visibilityState === 'visible') poll().catch(() => {}); }, POLL_MS);
  return el('section', {}, ui.title,
    muted('Your rules run first, then a model trained on your fixes, then the local LLM. Whatever is unsure waits here, and every fix teaches it.'),
    ui.status,
    el('div', { class: 'actions' },
      button('Categorise new rows', () => run(false), { class: 'primary' }), button('Ask the LLM again', () => run(true)), button('Retrain now', train)),
    ui.msg, ui.queue,
    folded('Your name on statements', ownerForm()), folded('Rules', ui.rules), folded('Categories', ui.categories), folded('Trained models', ui.models));
}

async function refresh() {
  try {
    const [categories, status, queue, rules, models] = await Promise.all(['/api/categories', '/api/categorise/status', '/api/review?group=1',
      '/api/rules', '/api/categorise/models'].map((path) => api('GET', path)));
    ui.title.textContent = queue.total ? `Review categories (${queue.total})` : 'Review categories';
    drawStatus(status);
    fill(ui.queue, ...queueTable(queue, categories, fix));
    fill(ui.rules, ...rulesTable(rules, categories, change));
    fill(ui.categories, ...categoriesTable(categories, change));
    fill(ui.models, modelsTable(models));
  } catch (e) { say(ui.msg, e.message, false); }
}

/** Pick up a run that finished in the background, such as the one an import starts. */
async function poll() {
  const s = await api('GET', '/api/categorise/status');
  if ((s.last_run?.finished_at ?? null) !== seenRun) await refresh(); else drawStatus(s);
}

/** Send a change, say how it went, and draw everything again. done: a text, or a function of the reply. */
async function change(method, path, body, done) {
  try {
    const r = await api(method, path, body);
    say(ui.msg, typeof done === 'function' ? done(r) : done, true);
    await refresh();
  } catch (e) { say(ui.msg, e.message, false); }
}

function fix(ids, categoryId, rule = null) {
  if (!categoryId) return say(ui.msg, 'Choose a category first.', false);
  return change('POST', '/api/review/fix', { ids, category_id: Number(categoryId), rule }, (r) =>
    `Fixed ${plural(r.fixed, 'row')}${r.rule ? `; your rules now cover ${plural(r.rules_matched, 'more row')}` : ''}. Retraining in the background.`);
}

// ── status and runs ──
function drawStatus(s) {
  const { active_model: model, last_run: last, train: training } = s;
  seenRun = last?.finished_at ?? null;
  const parts = [`${s.labels} fixes so far`,
    model ? `model ${model.version} gets ${percent(model.metrics?.accuracy)} right` : 'no trained model yet (it needs about 200 fixes)'];
  if (last && !last.error) {
    parts.push(`last run: ${last.transfers} transfers, ${last.rules} by rules, ${last.model} by the model, ${last.llm} by the LLM, ${last.review + last.unanswered} to review`);
  }
  for (const [label, problem] of [['last run', last?.error], ['LLM', last?.llm_skipped ?? last?.llm_error], ['retraining', training?.last?.error]]) {
    if (problem) parts.push(`${label}: ${problem}`);
  }
  if (s.running) parts.push('categorising now…');
  if (training?.running) parts.push('retraining…');
  ui.status.textContent = parts.join(' · ');
}

/** Only starts the run: with the LLM it can take minutes, and poll() picks up the result. */
async function run(redo) {
  try {
    drawStatus(await api('POST', '/api/categorise/run', { redo }));
    say(ui.msg, 'Working… this updates when it finishes.');
  } catch (e) { say(ui.msg, e.message, false); }
}

async function train() {
  say(ui.msg, 'Retraining…');
  try {
    const t = await api('POST', '/api/categorise/train');
    say(ui.msg, t.ok ? `Retrained on ${t.labels} fixes: ${t.reason ?? (t.promoted ? 'the new model is better and in use' : 'kept the current model')}.` : `Retraining failed: ${t.error}`, t.ok);
    await refresh();
  } catch (e) { say(ui.msg, e.message, false); }
}

const percent = (x) => (typeof x === 'number' ? `${Math.round(x * 100)}%` : '—');

const modelsTable = (models) => table(['Version', 'In use', 'Macro-F1', 'Accuracy', 'Tested on', 'Fixes', 'Note'], models.map((m) =>
  tableRow(m.version, m.active ? 'yes' : '', m.metrics?.macro_f1?.toFixed(2) ?? '—', percent(m.metrics?.accuracy), m.metrics?.test_month, String(m.n_labels ?? ''), m.reason)), 'None yet.');

// ── your name ──
function ownerForm() {
  const input = el('input', { placeholder: 'First Last (commas between spellings)' });
  api('GET', '/api/categorise/owner-names').then((r) => { input.value = r.names.join(', '); }).catch(() => {});
  const form = el('form', { class: 'form' }, field('Money to or from this name counts as a transfer, not income or spending', input),
    el('div', { class: 'actions' }, el('button', { type: 'submit' }, 'Save')));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const names = input.value.split(',').map((n) => n.trim()).filter(Boolean);
    change('PUT', '/api/categorise/owner-names', { names }, 'Saved.');
  });
  return form;
}
