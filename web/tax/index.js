// The Tax page. The result comes first; the documents and rules it is built from follow. Every figure is computed on the
// server by tested code, never by a model.
import { api, el, fill, folded, message, muted, say, taxYear } from '../lib/util.js';
import { checkSection } from './check.js';
import { documentsSection } from './documents.js';
import { gainsSection } from './gains.js';
import { packsTable } from './packs.js';
import { whatIfForm } from './what-if.js';

const ui = {};

export function init(root) {
  ui.year = el('select', { 'aria-label': 'Tax year', onchange: drawYear });
  ui.msg = message();
  for (const name of ['check', 'whatIf', 'gains', 'packs']) ui[name] = el('div');
  ui.rules = folded('Tax rules for each year', ui.packs);
  root.append(
    el('div', { class: 'page-head' }, el('h1', {}, 'Tax'), ui.year),
    muted('An estimate to check against, not tax advice.'), ui.msg,
    ui.check, folded('What if? Try other numbers', ui.whatIf),
    el('h2', {}, 'Capital gains'), ui.gains,
    el('h2', {}, 'Documents'), documentsSection({ onChange: drawYear }),
    el('h2', {}, 'Rules'), ui.rules);
  refresh();
}

/** Load the rules packs, then everything for the chosen year. */
async function refresh() {
  try {
    const { packs } = await api('GET', '/api/tax/rules');
    const years = packs.map((p) => p.tax_year);
    const chosen = [ui.year.value, taxYear(), years.at(-1)].find((y) => years.includes(y));
    fill(ui.year, ...years.map((y) => el('option', { value: y, selected: y === chosen }, y)));
    fill(ui.packs, packsTable(packs, approve));
    ui.rules.open ||= packs.some((p) => p.tax_year === chosen && !p.approved);   // nothing works until it is approved
    drawYear();
  } catch (e) { say(ui.msg, e.message, false); }
}

function drawYear() {
  const year = ui.year.value;
  if (!year) return;
  checkSection(ui.check, year);
  whatIfForm(ui.whatIf, year);
  gainsSection(ui.gains, year);
}

async function approve(year) {
  try {
    await api('POST', `/api/tax/rules/${year}/approve`);
    say(ui.msg, `The ${year} rules are approved: every test passed.`, true);
  } catch (e) { say(ui.msg, e.message, false); }
  refresh();
}
