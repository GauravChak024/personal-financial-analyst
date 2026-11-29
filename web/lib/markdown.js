// The little Markdown that answers and reports use: headings, lists, bold and italic. Builds elements, never HTML text.
import { el } from './util.js';

const STYLED = /\*\*([^*]+)\*\*|(?<!\w)_(.+?)_(?!\w)/g;   // _italic_ only around whole words: evidence ids hold underscores

function inline(text) {
  const out = [];
  let last = 0;
  for (const m of text.matchAll(STYLED)) {
    out.push(text.slice(last, m.index), m[1] !== undefined ? el('strong', {}, m[1]) : el('em', {}, m[2]));
    last = m.index + m[0].length;
  }
  return [...out, text.slice(last)].filter((x) => x !== '');
}

export function renderMarkdown(text) {
  const nodes = [];
  let list = null;
  for (const line of String(text ?? '').split('\n')) {
    const item = /^\s*(?:[-*]|\d+\.)\s+(.*)$/.exec(line);
    if (item) {
      if (!list) nodes.push(list = el('ul'));
      list.append(el('li', {}, ...inline(item[1])));
      continue;
    }
    if (line.trim()) list = null;   // a blank line between items doesn't end the list
    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    if (heading) nodes.push(el(`h${heading[1].length + 1}`, {}, ...inline(heading[2])));
    else if (line.trim()) nodes.push(el('p', {}, ...inline(line)));
  }
  return nodes;
}
