// Draws the charts with Chart.js (loaded on first use). A colour belongs to a series, never to a rank, and every chart
// sits beside a table with the same figures.
import { el } from './util.js';

const COLOURS = ['--series-1', '--series-2'];
const BAR = 20, ROW = 30;
let library = null;

function chartJs() {
  library ??= new Promise((resolve, reject) => {
    const s = el('script', { src: 'vendor/chart.umd.min.js' });
    s.addEventListener('load', () => resolve(window.Chart));
    s.addEventListener('error', () => { library = null; reject(new Error('the chart library did not load')); });
    document.head.append(s);
  });
  return library;
}

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const wholeRupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
const inr = (x) => wholeRupees.format(x);
/** 125000 → "₹1.25L", 23000000 → "₹2.3Cr": axis labels. */
function shortInr(x) {
  const a = Math.abs(x), sign = x < 0 ? '-' : '';
  const fmt = (v, unit) => `${sign}₹${Number(v.toFixed(2))}${unit}`;
  return a >= 1e7 ? fmt(a / 1e7, 'Cr') : a >= 1e5 ? fmt(a / 1e5, 'L') : a >= 1e3 ? fmt(a / 1e3, 'K') : fmt(a, '');
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const monthLabel = (s) => (/^\d{4}-\d{2}$/.test(String(s)) ? `${MONTHS[Number(String(s).slice(5)) - 1]} ${String(s).slice(2, 4)}` : String(s));
const clip = (s, n = 34) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** A ring with its names and shares beside it; "Other" is grey, so it never looks like a category of its own. */
function pieSettings(spec) {
  const colours = spec.labels.map((_, i) => (spec.hasOther && i === spec.labels.length - 1 ? css('--muted') : css(`--series-${i + 1}`)));
  return {
    type: 'doughnut',
    data: { labels: spec.labels, datasets: [{ label: spec.series[0].name, data: spec.series[0].values, backgroundColor: colours, borderColor: css('--panel'), borderWidth: 2 }] },
    options: { responsive: true, maintainAspectRatio: false, animation: false, cutout: '55%',
      plugins: { legend: { position: 'right', labels: { color: css('--fg'), boxWidth: 10, boxHeight: 10 } }, tooltip: tooltip({ title: () => '', label: (c) => ` ${c.label}: ${inr(c.raw)}` }) } },
  };
}

const tooltip = (callbacks) => ({ backgroundColor: css('--raised'), titleColor: css('--fg'), bodyColor: css('--fg'), borderColor: css('--line'), borderWidth: 1, callbacks });

/** spec (chart-specs.js) → Chart.js settings. */
function settings(spec, { onPick }) {
  if (spec.kind === 'pie') return pieSettings(spec);
  const bars = spec.kind === 'bars', lines = spec.kind === 'lines', stacked = spec.kind === 'stacked';
  const colours = COLOURS.map(css), surface = css('--panel'), muted = css('--muted'), line = css('--line');
  const amounts = { border: { display: false }, grid: { color: line }, ticks: { color: muted, callback: (v) => shortInr(v), maxTicksLimit: 6 }, stacked, beginAtZero: true };
  const names = { border: { color: line }, grid: { display: false }, stacked,
    ticks: { color: bars ? css('--fg') : muted, autoSkip: !bars, maxRotation: 0, callback(v) { return clip(this.getLabelForValue(v)); } } };
  return {
    type: lines ? 'line' : 'bar',
    data: { labels: spec.labels.map(monthLabel), datasets: spec.series.map((s, i) => ({
      label: s.name, data: s.values, backgroundColor: colours[i], borderColor: lines ? colours[i] : surface,
      ...(lines ? { borderWidth: 2, pointRadius: 0, pointHoverRadius: 5, pointHitRadius: 12, tension: 0 }
        : { maxBarThickness: BAR, borderWidth: stacked ? { top: 2 } : 0, borderRadius: stacked && i === 0 ? 0 : 4, categoryPercentage: 0.75, barPercentage: 0.9 }),
    })) },
    options: {
      indexAxis: bars ? 'y' : 'x', responsive: true, maintainAspectRatio: false, animation: false,
      interaction: { mode: 'index', axis: bars ? 'y' : 'x', intersect: false },
      scales: bars ? { x: amounts, y: names } : { x: names, y: amounts },
      onClick: onPick ? (_e, hits) => { if (hits.length) onPick(hits[0].index); } : undefined,
      onHover: onPick ? (e, hits) => { e.native.target.style.cursor = hits.length ? 'pointer' : 'default'; } : undefined,
      plugins: {
        legend: { display: spec.series.length > 1, position: 'top', align: 'start', labels: { color: css('--fg'), boxWidth: 10, boxHeight: 10 } },
        tooltip: tooltip({ title: (items) => monthLabel(spec.labels[items[0].dataIndex]), label: (c) => ` ${c.dataset.label}: ${inr(c.raw)}` }),
      },
    },
  };
}

/** A figure holding the chart. heading: show the title. onPick(index): a bar was clicked. */
export function chartFigure(spec, { heading = true, onPick = null } = {}) {
  const canvas = el('canvas', { role: 'img', 'aria-label': `${spec.title}. The same figures are in the table.` });
  const height = spec.kind === 'bars' ? spec.labels.length * (ROW + (spec.series.length - 1) * 14) + (spec.series.length > 1 ? 80 : 45) : 260;
  const box = el('div', { class: 'chart-box' }, canvas);
  box.style.height = `${height}px`;   // the security policy blocks style attributes
  const figure = el('figure', { class: 'chart' }, ...(heading ? [el('figcaption', {}, spec.title)] : []), box,
    ...(spec.note ? [el('p', { class: 'muted' }, spec.note)] : []));
  // Chart.js measures its box, so it starts once the figure is in the page.
  chartJs().then((Chart) => requestAnimationFrame(() => { if (canvas.isConnected) new Chart(canvas, settings(spec, { onPick })); }))
    .catch((e) => box.replaceChildren(el('p', { class: 'bad' }, e.message)));
  return figure;
}
