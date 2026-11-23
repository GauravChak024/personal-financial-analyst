// List the models a provider offers, using its stored key (for the model picker in Settings).
import { isLikelyChatModel } from './presets.js';

const trim = (u) => u.replace(/\/+$/, '');

export async function listModels(provider, key, { timeoutMs = 20000 } = {}) {
  const base = trim(provider.base_url);
  const headers = key ? { authorization: `Bearer ${key}` } : {};
  const res = await fetch(`${base}/models`, { headers, signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  if (!res.ok) {
    const hint = res.status === 401 || res.status === 403 ? ' (check the API key)' : '';
    throw new Error(`HTTP ${res.status}${hint}: ${text.slice(0, 200)}`);
  }
  const data = JSON.parse(text).data ?? [];
  return data
    .map((m) => {
      const id = String(m.id).replace(/^models\//, ''); // Gemini lists "models/<id>" but is called with "<id>"
      return { id, context_length: m.context_window ?? m.context_length ?? null, chat: isLikelyChatModel(id) };
    })
    .sort((a, b) => (b.chat - a.chat) || a.id.localeCompare(b.id));
}
