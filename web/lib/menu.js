// A "⋯" button with a small menu. The menu sits on the page itself, so a scrolling list can't cut it off.
import { el } from './util.js';

let close = () => {};

/** items: [{ label, onclick, danger? }] */
export function menuButton(label, items) {
  const button = el('button', { type: 'button', class: 'menu-button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': label }, '⋯');
  button.addEventListener('click', (e) => {
    e.stopPropagation();
    const wasOpen = button.getAttribute('aria-expanded') === 'true';
    close();
    if (!wasOpen) open(button, items, e.detail === 0);
  });
  return button;
}

function open(button, items, byKeyboard) {
  const menu = el('div', { class: 'menu', role: 'menu' }, ...items.map((i) => el('button', { type: 'button', role: 'menuitem', class: i.danger ? 'bad' : '',
    onclick: () => { close(); i.onclick(); } }, i.label)));
  const entries = [...menu.children];
  const onKey = (e) => {
    if (e.key === 'Escape') { close(); button.focus(); }
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    entries[(entries.indexOf(document.activeElement) + step + entries.length) % entries.length].focus();
  };
  const outside = (e) => { if (!menu.contains(e.target)) close(); };
  document.body.append(menu);
  const at = button.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(at.left, window.innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${at.bottom + menu.offsetHeight + 8 > window.innerHeight ? at.top - menu.offsetHeight - 4 : at.bottom + 4}px`;
  button.setAttribute('aria-expanded', 'true');
  document.addEventListener('keydown', onKey);
  document.addEventListener('click', outside);
  document.addEventListener('scroll', outside, true);
  close = () => {
    menu.remove();
    button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('keydown', onKey);
    document.removeEventListener('click', outside);
    document.removeEventListener('scroll', outside, true);
    close = () => {};
  };
  if (byKeyboard) entries[0].focus();
}
