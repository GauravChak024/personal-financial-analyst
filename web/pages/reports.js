// Reports: start a year review, follow its progress, read it, cancel or delete it.
import { api, button, el, fill, linkButton, message, modelName, muted, plural, say, select, taxYear, when } from '../lib/util.js';
import { renderMarkdown } from '../lib/markdown.js';

const POLL_MS = 1500;
const ui = {};
let timer = null;

export function init(root) {
  const year = select({ 'aria-label': 'Tax year' }, [0, 1, 2].map((back) => [taxYear(back), taxYear(back)]));
  ui.msg = message();
  ui.list = el('div');
  ui.view = el('article', { class: 'report' });
  root.append(
    el('div', { class: 'page-head' }, el('h1', {}, 'Reports'),
      el('div', { class: 'actions' }, year, button('Start year review', () => start(year.value), { class: 'primary' }))),
    muted('A review of your year: spending, income, subscriptions, capital gains and tax. Every figure comes from the app\'s own ' +
      'calculations, and a sentence whose figure can\'t be found there is removed.'),
    ui.msg, ui.list, ui.view);
  load().catch((e) => say(ui.msg, `Could not load reports: ${e.message}`, false));
}

async function start(year) {
  try {
    await api('POST', '/api/reports', { tax_year: year });
    say(ui.msg, `Writing the ${year} review in the background. Chat questions go first.`);
    await load();
  } catch (e) { say(ui.msg, e.message, false); }
}

const isLive = (r) => r.status === 'running' || r.status === 'queued';
const statusText = (r) => (isLive(r) ? `${r.stage ?? r.status} · ${r.progress}%` : r.status === 'failed' ? `failed: ${r.error ?? 'unknown error'}` : r.status);

async function load() {
  clearTimeout(timer);
  const { reports } = await api('GET', '/api/reports');
  fill(ui.list, ...reports.map(row), reports.length ? null : muted('No reports yet.'));
  if (reports.some(isLive)) timer = setTimeout(() => load().catch(() => {}), POLL_MS);
}

function row(r) {
  const act = (method, path) => async () => {
    if (method === 'DELETE') {
      if (!confirm(`Delete the ${r.tax_year} year review?`)) return;
      fill(ui.view);
    }
    try { await api(method, path); await load(); } catch (e) { say(ui.msg, e.message, false); }
  };
  return el('div', { class: 'report-row' },
    linkButton(el('strong', {}, `Year review ${r.tax_year}`), () => open(r.id)),
    el('span', { class: r.status === 'failed' ? 'bad small' : 'muted small' }, `${statusText(r)} · ${when(r.created_at)}`),
    isLive(r) ? el('progress', { max: '100', value: String(r.progress) }) : null,
    el('div', { class: 'actions' },
      isLive(r) ? button('Cancel', act('POST', `/api/reports/${r.id}/cancel`)) : null,
      button('Delete', act('DELETE', `/api/reports/${r.id}`), { class: 'quiet' })));
}

async function open(id) {
  const r = await api('GET', `/api/reports/${id}`);
  const removed = r.sections.filter((s) => s.removed?.length).length;
  const finished = r.sections.filter((s) => s.done).flatMap((s) => [el('h3', {}, s.title), ...renderMarkdown(s.markdown)]);
  fill(ui.view, el('h2', {}, `Year review ${r.tax_year}`),
    ...(r.report_md ? renderMarkdown(r.report_md.replace(/^# .*\n/, '')) : finished),
    r.status === 'done' ? el('p', { class: 'muted small' }, `Written by ${r.model ? modelName(r.model) : 'the local model'}.`,
      removed ? ` The number check removed a sentence from ${plural(removed, 'section')}.` : '') : null);
  ui.view.scrollIntoView({ block: 'start' });
}
