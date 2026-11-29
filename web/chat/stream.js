// Ask a question and read the answer as it is written: the server sends one JSON event per "data:" line.

export async function askStream(body, { signal, onEvent }) {
  const res = await fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, signal, body: JSON.stringify(body) });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `HTTP ${res.status}`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let rest = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    const lines = (rest + decoder.decode(value, { stream: true })).split('\n');
    rest = lines.pop();
    for (const line of lines) if (line.startsWith('data: ')) onEvent(JSON.parse(line.slice(6)));
  }
}

/** Put one event into the answer being written. Returns the new status line, or null to keep the current one. */
export function applyEvent(answer, ev) {
  switch (ev.type) {
    case 'status': return ev.text ?? '';
    case 'route':
      Object.assign(answer, { skill: ev.skill, thinking: ev.thinking });
      return ev.thinking ? 'Thinking…' : 'Looking at your data…';
    case 'tool_call':
      answer.tool_calls.push({ id: ev.id, name: ev.name, args: ev.args, evidence_id: null, summary: null });
      return `${toolLabel(ev.name)}…`;
    case 'tool_result': {
      const call = answer.tool_calls.find((c) => c.id === ev.id) ?? answer.tool_calls.at(-1);
      if (call) Object.assign(call, { evidence_id: ev.evidence_id, summary: ev.summary });
      return 'Writing the answer…';
    }
    case 'token': answer.content += ev.text ?? ''; return null;
    case 'final':
      Object.assign(answer, { content: ev.answer ?? answer.content, status: 'done', model: ev.model, cached_from: ev.cached ? 'cache' : null });
      return null;
    case 'error': Object.assign(answer, { status: 'error', error: ev.message }); return null;
    default: return null;
  }
}

const TOOLS = {
  get_schema: 'Data overview', spend_summary: 'Spending totals', search_transactions: 'Transactions', run_sql: 'Database query',
  spending_review: 'Month review', subscriptions: 'Subscriptions', anomalies: 'Unusual payments', list_categories: 'Categories',
  list_accounts: 'Accounts', sip_calc: 'SIP calculator', goal_calc: 'Goal calculator', returns_calc: 'Returns calculator',
  deposit_calc: 'Deposit calculator', inflation_calc: 'Inflation calculator', loan_calc: 'Loan calculator', search_docs: 'Documents',
  tax_calc: 'Tax calculator', tax_check: 'Tax check', capital_gains: 'Capital gains', get_rules: 'Tax rules',
};
export const toolLabel = (name) => TOOLS[name] ?? name.replaceAll('_', ' ');
