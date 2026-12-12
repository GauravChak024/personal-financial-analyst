// How one answer was made: every model call and tool call on one clock, for the Steps panel.

const ms = (iso) => Date.parse(iso);

/** Records are written when a step ends, so its start is that time less what it took. */
const step = (t0, ended, took, fields) => ({ ...fields, start_ms: Math.max(0, ms(ended) - (took ?? 0) - t0), ms: took ?? 0 });

export function answerTrace(message, calls, tools) {
  const t0 = ms(message.created_at);
  const steps = [
    ...calls.map((c) => step(t0, c.created_at, c.total_ms, { type: 'model', name: c.kind, model: c.model, outcome: c.outcome,
      prompt_tokens: c.prompt_tokens, cache_tokens: c.cache_tokens, completion_tokens: c.completion_tokens, first_token_ms: c.ttft_ms })),
    ...tools.map((e) => step(t0, e.created_at, e.ms, { type: 'tool', name: e.tool, evidence_id: e.id, rows: e.row_count, outcome: e.error ? 'error' : 'ok' })),
  ].sort((a, b) => a.start_ms - b.start_ms);
  const total = (key) => calls.reduce((n, c) => n + (c[key] ?? 0), 0);
  return {
    message_id: message.id, skill: message.skill, cached: Boolean(message.cached_from),
    total_ms: message.finished_at ? ms(message.finished_at) - t0 : null,
    model_calls: calls.length, tool_calls: tools.length,
    prompt_tokens: total('prompt_tokens'), cache_tokens: total('cache_tokens'), completion_tokens: total('completion_tokens'),
    steps,
  };
}
