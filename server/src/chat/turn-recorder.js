// Collects one answer from the agent's events: text, tool calls, traces and how it ended.

const int = (v) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Math.round(Number(v)) : null);

export function createTurnRecorder() {
  const s = { text: '', toolCalls: [], route: null, final: null, error: null, traces: [] };

  function add(ev) {
    switch (ev.type) {
      case 'token':
        if (typeof ev.text === 'string') s.text += ev.text;
        break;
      case 'route':
        s.route = { skill: ev.skill ?? null, thinking: ev.thinking ?? null, skill_version: ev.skill_version ?? null,
          prompts_version: ev.prompts_version ?? null };
        break;
      case 'tool_call':
        s.toolCalls.push({ id: ev.id ?? null, name: ev.name ?? null, args: ev.args ?? {}, evidence_id: null, summary: null });
        break;
      case 'tool_result': {
        const call = s.toolCalls.find((c) => c.id === ev.id && !c.evidence_id) ?? s.toolCalls.findLast((c) => c.name === ev.name);
        if (call) { call.evidence_id = ev.evidence_id ?? null; call.summary = ev.summary ?? null; }
        break;
      }
      case 'trace':
        s.traces.push({ kind: ev.step ?? 'agent', model: ev.model ?? null, prompt_tokens: int(ev.prompt_tokens), completion_tokens: int(ev.completion_tokens),
          cache_tokens: int(ev.cache_tokens), ttft_ms: int(ev.ttft_ms), total_ms: int(ev.total_ms), tool_calls: int(ev.tool_calls),
          outcome: ev.outcome ?? null });
        break;
      case 'final':
        s.final = ev;
        break;
      case 'error':
        s.error = { code: String(ev.code ?? 'agent_error'), message: String(ev.message ?? 'the agent failed') };
        break;
      default:
        break;   // status and future event types: relayed, not stored
    }
    return ev.type === 'final' || ev.type === 'error';   // true = the stream is over
  }

  /** The assistant message's fields once the turn is over. outcome: done | error | aborted. */
  function result({ status, dataLeavesLaptop, error = null }) {
    const f = s.final ?? {};
    const err = error ?? s.error;
    return {
      status,
      content: typeof f.answer === 'string' ? f.answer : s.text,
      skill: f.skill ?? s.route?.skill ?? null,
      skill_version: s.route?.skill_version ?? null,      // which skill text answered
      prompts_version: s.route?.prompts_version ?? null,
      model: f.model ?? s.traces.at(-1)?.model ?? null,
      thinking: f.thinking ?? s.route?.thinking ?? null,
      budget_exhausted: f.budget_exhausted ?? null,
      data_left_laptop: dataLeavesLaptop || !!f.data_left_laptop,
      tool_calls: s.toolCalls,
      evidence_ids: Array.isArray(f.evidence_ids) ? f.evidence_ids : s.toolCalls.map((c) => c.evidence_id).filter(Boolean),
      unverified_numbers: Array.isArray(f.unverified_numbers) ? f.unverified_numbers : [],
      error_code: status === 'done' ? null : err?.code ?? null,
      error: status === 'done' ? null : err?.message ?? null,
    };
  }

  return { add, result, state: s };
}
