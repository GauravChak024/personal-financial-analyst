// Known model providers, so connecting one is: pick it, paste the key. Cloud ones start with totals only.

export const PRESETS = [
  {
    id: 'groq', label: 'Groq', type: 'openai_compatible', base_url: 'https://api.groq.com/openai/v1',
    key_url: 'https://console.groq.com/keys', recommended: 'openai/gpt-oss-120b', context_length: 131072,
    note: 'Free plan: 30 requests/min, 8K tokens/min, 200K tokens/day per model. gpt-oss-120b scored best in our evals.',
  },
  {
    id: 'gemini', label: 'Google Gemini', type: 'openai_compatible',
    base_url: 'https://generativelanguage.googleapis.com/v1beta/openai', key_url: 'https://aistudio.google.com/apikey',
    recommended: 'gemini-3.5-flash-lite', context_length: 1048576,
    note: 'Free tier limits are small and per model (see AI Studio → Rate Limit); free-tier content may be used by Google to improve its products.',
  },
  {
    id: 'openai', label: 'OpenAI', type: 'openai_compatible', base_url: 'https://api.openai.com/v1',
    key_url: 'https://platform.openai.com/api-keys', recommended: '', context_length: null, note: '',
  },
  {
    id: 'ollama', label: 'Ollama (local)', type: 'ollama', base_url: 'http://127.0.0.1:11434/v1',
    key_url: '', recommended: '', context_length: null, note: 'Runs on this laptop; no key needed.',
  },
  {
    id: 'custom', label: 'Other OpenAI-compatible', type: 'openai_compatible', base_url: '',
    key_url: '', recommended: '', context_length: null, note: 'Any server with /v1/chat/completions (vLLM, LM Studio, a gateway…).',
  },
];

/** Ids that are not chat models (speech, images, embeddings, safety classifiers): listed last, unselected. */
const NON_CHAT = /whisper|tts|transcribe|orpheus|embed|guard|safeguard|image|banana|lyria|veo|imagen|robotics|computer-use|moderation|dall-e|audio|realtime/i;

export function isLikelyChatModel(id) {
  return !NON_CHAT.test(id);
}
