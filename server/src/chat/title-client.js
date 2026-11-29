// Asks the model for a short conversation title.

const MAX_WORDS = 6;
const MAX_CHARS = 60;
const SCHEMA = { type: 'object', properties: { title: { type: 'string' } }, required: ['title'], additionalProperties: false };
const SYSTEM = 'You name conversations in a personal-finance app. Reply with JSON {"title": "..."}: a title of at most ' +
  `${MAX_WORDS} words saying what the question is about. No quotes, no ending punctuation, no amounts.`;

/** A model's title made tidy: no quotes or ending punctuation, at most 6 words and 60 characters; null if empty. */
export function cleanTitle(raw) {
  const words = String(raw ?? '').replace(/[\r\n]+/g, ' ').trim().replace(/^["'“‘]+|["'”’]+$/g, '').replace(/[\s.!?:;,]+$/, '')
    .split(/\s+/).filter(Boolean).slice(0, MAX_WORDS);
  const title = words.join(' ').slice(0, MAX_CHARS).trim();
  return title || null;
}

/** POST /chat/completions → the cleaned title, or null. Throws on HTTP errors and timeouts. */
export function createTitleClient({ fetchImpl = fetch } = {}) {
  return {
    async title(llm, question) {
      const res = await fetchImpl(`${llm.base_url.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(llm.api_key ? { authorization: `Bearer ${llm.api_key}` } : {}) },
        body: JSON.stringify({
          model: llm.model, temperature: 0, max_tokens: 40,
          messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: `Question: ${question.slice(0, 1000)}` }],
          response_format: { type: 'json_schema', json_schema: { name: 'title', strict: true, schema: SCHEMA } },
          ...(llm.local ? { chat_template_kwargs: { enable_thinking: false } } : {}),
        }),
        signal: AbortSignal.timeout(llm.timeout_ms),
      });
      if (!res.ok) throw new Error(`titles model: HTTP ${res.status}`);
      const content = (await res.json()).choices?.[0]?.message?.content ?? '';
      return cleanTitle(JSON.parse(content).title);
    },
  };
}
