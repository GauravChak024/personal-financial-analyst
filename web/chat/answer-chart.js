// The chart under an answer, drawn from the evidence of its own tool calls. m.chart remembers whether it is open.
import { api, button, muted } from '../lib/util.js';
import { chartFigure } from '../lib/charts.js';
import { CHART_TOOLS, chartFor, wantsChart } from '../lib/chart-specs.js';

const drawable = (m) => (m.tool_calls ?? []).filter((c) => c.evidence_id && CHART_TOOLS.has(c.name));

/** The last drawable tool call decides: answers are usually written from it. */
async function load(m, question, redraw) {
  m.chart = { open: true, note: 'Loading the chart…' };
  redraw();
  try {
    for (const call of drawable(m).reverse()) {
      const { result } = await api('GET', `/api/evidence/${encodeURIComponent(call.evidence_id)}`);
      m.chart.spec = chartFor(call.name, result, question);
      if (m.chart.spec) break;
    }
    m.chart.note = 'Nothing to draw here: a chart needs at least two amounts to compare.';
  } catch (e) { m.chart.note = `The chart could not be loaded: ${e.message}`; }
  redraw();
}

/** Open the chart by itself when the question asks to see one. */
export function autoChart(m, question, redraw) {
  if (m?.status === 'done' && !m.chart && wantsChart(question) && drawable(m).length) load(m, question, redraw);
}

/** → { button, figure }, either may be null. */
export function chartParts(m, question, redraw) {
  if (m.status !== 'done' || !drawable(m).length) return { button: null, figure: null };
  const open = Boolean(m.chart?.open);
  const toggle = () => {
    if (!m.chart) return load(m, question, redraw);
    m.chart.open = !open;
    return redraw();
  };
  return {
    button: button(open ? 'Hide chart' : 'Show chart', toggle, { class: 'chip', 'aria-expanded': String(open) }),
    figure: !open ? null : m.chart.spec ? chartFigure(m.chart.spec) : muted(m.chart.note),
  };
}
