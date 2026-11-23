// The Test button: reachable, tool calling, JSON output, context length. Each check reports on its own.

const TEST_TOOL = {
  name: 'spend_summary',
  description: 'Total spending for a category over a date range.',
  schema: {
    type: 'object',
    properties: { category: { type: 'string' }, months: { type: 'integer' } },
    required: ['category', 'months'],
  },
};
const TEST_JSON_SCHEMA = {
  type: 'object',
  properties: { category: { type: 'string', enum: ['Food delivery', 'Groceries', 'Fuel'] } },
  required: ['category'],
  additionalProperties: false,
};
const JSON_PROMPT = 'Classify this transaction: "UPI/DR/123/SWIGGY/YESB/swiggy@ybl/Payment". Reply as JSON.';
const TOOL_PROMPT = 'How much did I spend on food delivery in the last 3 months?';

const isLocalType = (t) => t === 'llamacpp' || t === 'ollama' || t === 'vllm';

/** Model ids as listed by /models vs as used in requests: Gemini lists "models/<id>" but is called with "<id>". */
export function offersModel(listedIds, model) {
  const bare = (id) => id.replace(/^models\//, '');
  return listedIds.some((id) => id === model || bare(id) === bare(model));
}

async function timed(name, fn) {
  const t0 = performance.now();
  try {
    const detail = await fn();
    return { check: name, ok: true, ms: Math.round(performance.now() - t0), detail };
  } catch (e) {
    return { check: name, ok: false, ms: Math.round(performance.now() - t0), detail: String(e.message ?? e).slice(0, 300) };
  }
}

async function http(url, { method = 'GET', headers = {}, body, timeoutMs }) {
  const res = await fetch(url, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
  try { return JSON.parse(text); } catch { return text; }
}

function openaiHeaders(key) { return key ? { authorization: `Bearer ${key}` } : {}; }
const trim = (u) => u.replace(/\/+$/, '');

/** Run all checks for one provider. `key` is fetched from the credential store by the caller and never logged. */
export async function testProvider(p, key, { fetchTimeoutMs } = {}) {
  const base = trim(p.base_url);
  const timeoutMs = fetchTimeoutMs ?? Math.min(p.timeout_ms ?? 120000, 120000);
  const model = p.model || undefined;
  const results = [];

  // OpenAI-compatible: llama.cpp, Ollama, vLLM, cloud gateways.
  const chat = (extra) => http(`${base}/chat/completions`, {
    method: 'POST', headers: openaiHeaders(key), timeoutMs,
    body: {
      model: model ?? 'local', temperature: 0, max_tokens: 200,
      // Qwen3.x thinking off for a quick test ; other servers ignore unknown fields.
      ...(isLocalType(p.type) ? { chat_template_kwargs: { enable_thinking: false } } : {}),
      ...extra,
    },
  });

  let models = [];
  results.push(await timed('reachable', async () => {
    const r = await http(`${base}/models`, { headers: openaiHeaders(key), timeoutMs });
    models = (r.data ?? []).map((m) => m.id);
    if (p.model && models.length && !offersModel(models, p.model) && p.type !== 'llamacpp') {
      throw new Error(`model "${p.model}" not offered; available: ${models.slice(0, 8).join(', ')}`);
    }
    return `models: ${models.slice(0, 5).join(', ') || '(none listed)'}`;
  }));
  if (!results[0].ok) {
    for (const c of ['tool_calling', 'json_schema', 'context_length']) results.push({ check: c, ok: false, ms: 0, detail: 'skipped: not reachable' });
    return summarise(results);
  }

  results.push(await timed('tool_calling', async () => {
    const r = await chat({
      messages: [{ role: 'user', content: TOOL_PROMPT }],
      tools: [{ type: 'function', function: { name: TEST_TOOL.name, description: TEST_TOOL.description, parameters: TEST_TOOL.schema } }],
      tool_choice: 'required',
    });
    const call = r.choices?.[0]?.message?.tool_calls?.[0];
    if (!call) throw new Error('no tool call returned');
    JSON.parse(call.function.arguments);
    return `${call.function.name}(${call.function.arguments})`;
  }));

  results.push(await timed('json_schema', async () => {
    const check = (r) => {
      const c = r.choices?.[0];
      if (c?.finish_reason === 'length') throw new Error('truncated');
      const v = JSON.parse(c?.message?.content ?? '');
      if (!TEST_JSON_SCHEMA.properties.category.enum.includes(v.category)) throw new Error(`invalid: ${c.message.content}`);
      return v;
    };
    try {
      const v = check(await chat({
        messages: [{ role: 'user', content: JSON_PROMPT }],
        response_format: { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema: TEST_JSON_SCHEMA } },
      }));
      return `json_schema supported: ${JSON.stringify(v)}`;
    } catch (e) {
      // Fallback path the app will use for this provider: JSON mode + validation + one retry.
      const v = check(await chat({
        messages: [{ role: 'user', content: `${JSON_PROMPT} Use exactly {"category": "<Food delivery|Groceries|Fuel>"}.` }],
        response_format: { type: 'json_object' },
      }));
      return `json_schema not supported (${e.message}); json_object mode works: ${JSON.stringify(v)}`;
    }
  }));

  results.push(await timed('context_length', async () => {
    if (p.type === 'llamacpp') {
      const root = base.replace(/\/v1$/, '');
      const props = await http(`${root}/props`, { timeoutMs });
      const nCtx = props.default_generation_settings?.n_ctx;
      const slots = props.total_slots ?? 1;
      if (!nCtx) throw new Error('n_ctx not reported');
      return { n_ctx: nCtx, slots, per_slot: Math.floor(nCtx / slots), configured: p.context_length ?? null };
    }
    if (p.type === 'ollama') {
      const root = base.replace(/\/v1$/, '');
      const show = await http(`${root}/api/show`, { method: 'POST', body: { model: p.model }, timeoutMs });
      const key = Object.keys(show.model_info ?? {}).find((k) => k.endsWith('.context_length'));
      return { n_ctx: key ? show.model_info[key] : null, configured: p.context_length ?? null };
    }
    if (!p.context_length) throw new Error('not reported by this API: enter it in the form');
    return { configured: p.context_length };
  }));
  return summarise(results);
}

function summarise(results) {
  return { ok: results.every((r) => r.ok), tested_at: new Date().toISOString(), results };
}
