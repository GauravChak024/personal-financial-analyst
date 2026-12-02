// What every page uses: fetch, DOM and display helpers. Text only ever goes in as text, so data can't inject markup.

export async function api(method, path, body) {
  const r = await fetch(path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  return answer(r);
}

/** Post a form with a file in it. */
export const postForm = async (path, formData) => answer(await fetch(path, { method: 'POST', body: formData }));

async function answer(r) {
  if (r.status === 204) return null;
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error ?? `HTTP ${r.status}`), { data });
  return data;
}

// ── elements ──
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (typeof v === 'boolean') { if (v) node.setAttribute(k, ''); }
    else if (v !== undefined && v !== null) node.setAttribute(k, v);
  }
  return fill(node, ...children);
}

/** Replace what a node holds. Empty values are skipped, so a page can write `condition ? node : null`. */
export function fill(node, ...children) {
  node.replaceChildren(...children.filter((c) => c !== null && c !== undefined && c !== ''));
  return node;
}

export const button = (label, onclick, attrs = {}) => el('button', { type: 'button', onclick, ...attrs }, label);
export const linkButton = (label, onclick, attrs = {}) => button(label, onclick, { class: 'link', ...attrs });
export const field = (label, control, attrs = {}) => el('label', attrs, label, control);
export const muted = (...text) => el('p', { class: 'muted' }, ...text);
/** A section that starts closed. */
export const folded = (title, ...body) => el('details', {}, el('summary', {}, title), ...body);
/** choices: [[value, text]] */
export const options = (choices, chosen) => choices.map(([value, text]) => el('option', { value, selected: value === chosen }, text));
export const select = (attrs, choices, chosen) => el('select', attrs, ...options(choices, chosen));

/** A right-aligned table cell or heading. */
export const num = (text) => ({ num: true, text });
const cell = (tag, c) => (c instanceof HTMLTableCellElement ? c : el(tag, c?.num ? { class: 'num' } : {}, c?.num ? c.text : c ?? ''));
export const tableRow = (...cells) => el('tr', {}, ...cells.map((c) => cell('td', c)));
/** rows: <tr> elements, or a <tbody> the page fills later. empty: what to say when there are none. */
export function table(heads, rows, empty = 'Nothing here yet.') {
  const list = Array.isArray(rows) && !rows.length ? [tableRow(el('td', { colspan: heads.length, class: 'muted' }, empty))] : rows;
  return el('div', { class: 'table-box' }, el('table', { class: 'grid' }, el('thead', {}, el('tr', {}, ...heads.map((h) => cell('th', h)))),
    Array.isArray(list) ? el('tbody', {}, ...list) : list));
}

/** A status line: say(node, 'Saved.', true). ok: true good, false bad, null neither. */
export const message = () => el('p', { class: 'msg', role: 'status' });
export function say(node, text, ok = null) {
  node.textContent = text;
  node.className = `msg ${ok === true ? 'ok' : ok === false ? 'bad' : 'muted'}`;
}

// ── display ──
const INR = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
export const money = (paise) => (paise === null || paise === undefined ? '—' : INR.format(paise / 100));
/** "/models/Qwen3.5-9B-Q4_K_M.gguf" → "Qwen3.5-9B": llama.cpp names a model by its file. */
export const modelName = (m) => (/\.gguf$/i.test(m) ? m.split(/[\\/]/).at(-1).replace(/(-Q\d\w*)?\.gguf$/i, '') : m);
export const when = (iso) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
export const plural = (n, word) => `${n.toLocaleString('en-IN')} ${word}${n === 1 ? '' : 's'}`;

let today = new Date().toISOString().slice(0, 10);
/** The server's date, which the demo fixes to the end of its made-up year. */
export async function loadToday() { ({ today } = await api('GET', '/api/today')); }

/** The tax year of today, or some years before it: taxYear(1) is last year's. */
export function taxYear(back = 0) {
  const [year, month] = today.split('-').map(Number), y = year - (month < 4 ? 1 : 0) - back;
  return `${y}-${String((y + 1) % 100).padStart(2, '0')}`;
}
