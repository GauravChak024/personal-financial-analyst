// Which model a job uses, and the privacy rule for all of them: a provider set to "aggregates only" never gets the user's
// rows or words.
import { ValidationError } from '../lib/errors.js';

const LOCAL_TYPES = new Set(['llamacpp', 'ollama', 'vllm']);

/** rows: the call sends the user's own rows or words. maxTimeoutMs: a cap for background jobs. */
export function modelFor(providers, role, { rows = false, maxTimeoutMs = Infinity } = {}) {
  const mapped = providers.roles().find((r) => r.role === role);
  const match = mapped && providers.withKey(mapped.provider_id);
  if (!match) throw new ValidationError(`no model is mapped to the ${role} role: set one in Settings`);
  const { provider, key } = match;
  const rowsAllowed = provider.privacy_mode !== 'aggregates';
  if (rows && !rowsAllowed) {
    throw new ValidationError(`"${provider.name}" is set to aggregates only, so your data is not sent to it. Map the ${role} role to a local model, or allow raw rows for it in Settings.`);
  }
  return {
    llm: { base_url: provider.base_url, model: mapped.model || provider.model, api_key: key ?? null,
      context_length: provider.context_length ?? null, timeout_ms: Math.min(provider.timeout_ms ?? 120_000, maxTimeoutMs), local: LOCAL_TYPES.has(provider.type) },
    provider, rowsAllowed, dataLeavesLaptop: provider.privacy_mode !== 'local',
  };
}

/** The same for jobs that can do without a model: { llm } or { llm: null, skipped: why }. */
export function modelOrReason(providers, role, options) {
  try { return { llm: modelFor(providers, role, options).llm, skipped: null }; } catch (e) {
    if (e instanceof ValidationError) return { llm: null, skipped: e.message };
    throw e;
  }
}
