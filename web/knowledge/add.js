// The two ways to add a document: upload a file, or save a web page.
import { api, el, field, folded, message, postForm, say, select } from '../lib/util.js';

const COLLECTIONS = { personal: 'Personal (policies, agreements)', 'tax-rules': 'Tax rules (FAQs, circulars, the Act)', 'web-cache': 'Saved web pages' };
const TYPES = ['policy', 'agreement', 'certificate', 'faq', 'act', 'circular', 'instructions', 'web_page', 'other'];

export const addFileForm = (onAdded) => addForm({
  title: 'Upload a file', submit: 'Add', busy: 'Uploading…', collections: ['personal', 'tax-rules'], type: 'policy', onAdded,
  source: field('PDF, HTML, TXT or Markdown, without a password', el('input', { type: 'file', name: 'file', required: true, accept: '.pdf,.html,.htm,.txt,.md' }), { class: 'wide' }),
  send: (data) => postForm('/api/documents', data),
});

export const addPageForm = (onAdded) => addForm({
  title: 'Save a web page', submit: 'Fetch and add', busy: 'Fetching…', collections: ['web-cache', 'tax-rules'], type: 'web_page', onAdded,
  source: field('Address (public https pages only)', el('input', { name: 'url', type: 'url', required: true, placeholder: 'https://…' }), { class: 'wide' }),
  extra: el('label', { class: 'check wide' }, el('input', { type: 'checkbox', name: 'watch' }), 'Check it daily and index it again when it changes'),
  send: (data) => api('POST', '/api/urls', { ...Object.fromEntries([...data].map(([k, v]) => [k, v || null])), watch: data.has('watch') }),
});

function addForm({ title, submit, busy, collections, type, source, extra = null, send, onAdded }) {
  const msg = message();
  const day = (name) => el('input', { name, type: 'date' });
  const form = el('form', { class: 'form', autocomplete: 'off' }, el('h3', {}, title), source,
    field('Collection', select({ name: 'collection' }, collections.map((c) => [c, COLLECTIONS[c]]))),
    field('Type', select({ name: 'doc_type' }, TYPES.map((t) => [t, t.replace('_', ' ')]), type)), extra,
    el('div', { class: 'wide' }, folded('Title, tax year and validity', el('div', { class: 'two' },
      field('Title', el('input', { name: 'title', maxlength: '200' })),
      field('Tax year (tax rules only)', el('input', { name: 'tax_year', placeholder: '2025-26', pattern: '\\d{4}-\\d{2}' })),
      field('Valid from', day('valid_from')), field('Valid until', day('valid_until'))))),
    el('div', { class: 'actions' }, el('button', { type: 'submit' }, submit)), msg);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    say(msg, busy);
    try {
      const { document: added } = await send(new FormData(form));
      say(msg, `Added "${added.title}". It can be used once it is indexed.`, true);
      form.reset();
      onAdded();
    } catch (err) { say(msg, err.message, false); }
  });
  return form;
}
