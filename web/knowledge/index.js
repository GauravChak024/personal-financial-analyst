// The Knowledge page: the documents answers can quote, the forms that add them, and a box to try a search.
import { api, button, el, fill, message, muted, plural, say, table, tableRow } from '../lib/util.js';
import { addFileForm, addPageForm } from './add.js';
import { documentRow } from './document-row.js';
import { searchBox } from './search.js';

const POLL_MS = 3000;
const ui = {};
let busy = false;   // something is being indexed, so keep asking how it is going

export function init(root) {
  ui.rows = el('tbody');
  ui.msg = message();
  ui.index = el('p', { class: 'muted small', role: 'status' });
  root.append(
    el('div', { class: 'page-head' }, el('h1', {}, 'Knowledge')),
    muted('Policies, agreements and tax pages the assistant can quote, with the section and page. Amounts never come from here: they come from your transactions.'),
    table(['Title', 'Kind', 'Valid', 'Status', 'Source', ''], ui.rows), ui.msg, ui.index,
    el('h2', {}, 'Add a document'),
    el('div', { class: 'two' }, addFileForm(refresh), addPageForm(refresh)),
    el('h2', {}, 'Try a search'), searchBox());
  refresh();
  setInterval(() => { if (busy && !root.hidden && document.visibilityState === 'visible') refresh(); }, POLL_MS);
}

async function refresh() {
  try {
    const [{ rows }, status] = await Promise.all([api('GET', '/api/documents'), api('GET', '/api/rag/status')]);
    fill(ui.rows, ...(rows.length ? rows.map((d) => documentRow(d, act)) : [tableRow(el('td', { colspan: '6', class: 'muted' }, 'No documents yet. Add a policy or a tax page below.'))]));
    drawIndex(status);
    busy = Boolean(status.reindex_job) || rows.some((d) => d.job || d.status === 'queued' || d.status === 'ingesting');
  } catch (e) { say(ui.msg, e.message, false); }
}

/** Send a change, say how it went, and draw the list again. */
async function act(method, path, body, done) {
  try {
    await api(method, path, body);
    say(ui.msg, done, true);
    await refresh();
  } catch (e) { say(ui.msg, e.message, false); }
}

function drawIndex(s) {
  if (!s.worker) {
    fill(ui.index, `Search is not available: ${s.worker_error ?? 'the AI worker is not running'}`);
    return;
  }
  const old = s.stale_documents;
  const reindex = button(old ? 'Index the older ones again' : 'Index everything again',
    () => act('POST', '/api/rag/reindex', { all: !old }, 'Indexing in the background.'), { class: 'quiet' });
  fill(ui.index, `${plural(s.worker.chunks, 'section')} searchable, indexed by ${s.embed_model}.`, old ? ` ${plural(old, 'document')} made with an older model.` : null,
    s.reindex_job ? ` Indexing again: ${s.reindex_job.progress}%.` : reindex);
}
