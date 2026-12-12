// The shell: one section per page, shown by the address (#name or #name?filter=value).
import { el, loadToday } from './lib/util.js';
import * as chat from './chat/index.js';
import * as dashboard from './pages/dashboard.js';
import * as transactions from './pages/transactions.js';
import * as imports from './imports/index.js';
import * as tax from './tax/index.js';
import * as knowledge from './knowledge/index.js';
import * as reports from './pages/reports.js';
import * as settings from './settings/index.js';

// A page exports init(root), called once, and may export show(params), called at every visit.
const PAGES = { chat, dashboard, transactions, imports, tax, knowledge, reports, settings };
const title = (name) => name[0].toUpperCase() + name.slice(1);
const views = new Map();

const nav = document.querySelector('.top nav'), main = document.querySelector('main');
for (const name of Object.keys(PAGES)) {
  const link = el('a', { href: `#${name}` }, title(name));
  const root = el('section', { id: `page-${name}`, hidden: true });
  nav.append(link);
  main.append(root);
  views.set(name, { link, root, started: false });
}

function show() {
  const [wanted, query = ''] = location.hash.slice(1).split('?');
  const current = views.has(wanted) ? wanted : 'chat';
  for (const [name, { link, root }] of views) {
    root.hidden = name !== current;
    link.classList.toggle('active', name === current);
  }
  document.title = `${title(current)} · Financial Analyst`;
  const view = views.get(current);
  if (!view.started) { view.started = true; PAGES[current].init(view.root); }
  PAGES[current].show?.(new URLSearchParams(query));
}

window.addEventListener('hashchange', show);
loadToday().catch(() => {}).finally(show);
