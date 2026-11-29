// The conversation list: search, open, pin, rename and delete.
import { api, button, el, fill } from '../lib/util.js';
import { menuButton } from '../lib/menu.js';

/** onOpen(id) and onNew() switch the conversation; current() is the open one's id. */
export function conversationList({ onOpen, onNew, current, footer }) {
  let rows = [], wait = null;
  const search = el('input', { type: 'search', placeholder: 'Search', 'aria-label': 'Search conversations' });
  const list = el('ul', { class: 'conv-list' });
  search.addEventListener('input', () => { clearTimeout(wait); wait = setTimeout(() => load().catch(() => {}), 250); });

  async function load() {
    const q = search.value.trim();
    rows = await api('GET', `/api/conversations${q ? `?q=${encodeURIComponent(q)}` : ''}`);
    draw();
  }

  function draw() {
    fill(list, ...rows.map(item), rows.length ? null : el('li', { class: 'muted small' }, search.value.trim() ? 'No matches.' : 'No conversations yet.'));
  }

  function item(c) {
    const node = el('li', { class: c.id === current() ? 'conv active' : 'conv' },
      button(`${c.pinned ? '📌 ' : ''}${c.title}`, () => onOpen(c.id), { class: 'conv-open', title: c.title }),
      menuButton(`Options for "${c.title}"`, [
        { label: c.pinned ? 'Unpin' : 'Pin', onclick: () => change(c, { pinned: !c.pinned }) },
        { label: 'Rename', onclick: () => rename(c, node) },
        { label: 'Delete', onclick: () => remove(c), danger: true }]));
    return node;
  }

  async function change(c, body) {
    await api('PATCH', `/api/conversations/${c.id}`, body);
    await load();
  }

  function rename(c, node) {
    const input = el('input', { value: c.title, maxlength: '120', 'aria-label': 'New title' });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') input.value = c.title;
      if (e.key === 'Escape' || e.key === 'Enter') input.blur();
    });
    input.addEventListener('blur', () => {
      const title = input.value.trim();
      if (title && title !== c.title) change(c, { title }); else draw();
    });
    fill(node, input);
    input.select();
  }

  async function remove(c) {
    if (!confirm(`Delete "${c.title}" with its messages and evidence?`)) return;
    await api('DELETE', `/api/conversations/${c.id}`);
    if (c.id === current()) onNew();
    await load();
  }

  const node = el('nav', { class: 'convs', 'aria-label': 'Conversations' }, button('New conversation', onNew), search, list, footer);
  return { node, load, draw };
}
