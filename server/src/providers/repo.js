// Provider settings and role → model mapping. Keys go to the credential store, never to app.db.
import { ValidationError } from '../lib/errors.js';

const PROVIDER_TYPES = ['llamacpp', 'ollama', 'vllm', 'openai_compatible'];
const PRIVACY_MODES = ['local', 'aggregates', 'raw_rows'];
// Embeddings and reranking always use the local servers, so they aren't roles.
export const ROLES = ['chat', 'deep_job', 'categorisation', 'titles', 'escalation'];
/** Escalation is the hosted model for hard questions. Unset means local only, the default. */
export const OPTIONAL_ROLES = ['escalation'];

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

function isLoopbackUrl(u) {
  try { return LOOPBACK.has(new URL(u).hostname); } catch { return false; }
}

const now = () => new Date().toISOString();

/** Public view: never includes the key or the key reference. hasKey: is the key still in the store? */
function viewOf(row, hasKey) {
  if (!row) return null;
  const { key_ref, last_test_json, ...rest } = row;
  return { ...rest, has_key: !!key_ref && hasKey(key_ref), last_test: last_test_json ? JSON.parse(last_test_json) : null };
}

function validate(input, { partial = false } = {}) {
  const out = {};
  const str = (k, max = 300) => {
    if (input[k] === undefined) return;
    if (typeof input[k] !== 'string' || input[k].length > max) throw new ValidationError(`${k}: must be a string up to ${max} chars`);
    out[k] = input[k].trim();
  };
  const int = (k, min, max) => {
    if (input[k] === undefined || input[k] === null || input[k] === '') { if (input[k] !== undefined) out[k] = null; return; }
    const n = Number(input[k]);
    if (!Number.isInteger(n) || n < min || n > max) throw new ValidationError(`${k}: integer ${min}–${max}`);
    out[k] = n;
  };
  str('name', 80); str('base_url', 300); str('model', 200);
  if (input.type !== undefined) {
    if (!PROVIDER_TYPES.includes(input.type)) throw new ValidationError(`type: one of ${PROVIDER_TYPES.join(', ')}`);
    out.type = input.type;
  }
  if (input.privacy_mode !== undefined) {
    if (!PRIVACY_MODES.includes(input.privacy_mode)) throw new ValidationError(`privacy_mode: one of ${PRIVACY_MODES.join(', ')}`);
    out.privacy_mode = input.privacy_mode;
  }
  int('context_length', 512, 10_000_000); int('timeout_ms', 1000, 3_600_000);
  if (out.base_url !== undefined) {
    let u;
    try { u = new URL(out.base_url); } catch { throw new ValidationError('base_url: not a valid URL'); }
    if (!['http:', 'https:'].includes(u.protocol)) throw new ValidationError('base_url: http or https only');
    if (u.protocol === 'http:' && !LOOPBACK.has(u.hostname)) throw new ValidationError('base_url: remote providers must use https');
  }
  if (!partial) {
    for (const k of ['name', 'type', 'base_url']) if (!out[k]) throw new ValidationError(`${k}: required`);
  }
  return out;
}

/** 'local' (all data) only for a loopback URL; anything remote defaults to aggregates only. */
function resolvePrivacy(baseUrl, requested) {
  const local = isLoopbackUrl(baseUrl);
  if (requested === 'local' && !local) throw new ValidationError('privacy_mode "local" is only allowed for a 127.0.0.1/localhost URL');
  return requested ?? (local ? 'local' : 'aggregates');
}

export function createProvidersRepo(db, secrets) {
  const publicView = (row) => viewOf(row, (ref) => secrets.get(ref) !== null);
  const get = (id) => db.prepare('SELECT * FROM providers WHERE id = ?').get(id);

  function setKey(id, apiKey) {
    const account = `provider:${id}`;
    if (apiKey) {
      secrets.set(account, apiKey);
      db.prepare('UPDATE providers SET key_ref = ?, key_last4 = ? WHERE id = ?').run(account, apiKey.slice(-4), id);
    } else {
      secrets.delete(account);
      db.prepare('UPDATE providers SET key_ref = NULL, key_last4 = NULL WHERE id = ?').run(id);
    }
  }

  return {
    keyPlace: secrets.place,
    list: () => db.prepare('SELECT * FROM providers ORDER BY id').all().map(publicView),
    get: (id) => publicView(get(id)),
    /** Internal only: the full row plus the key, for making calls. Never send this to the browser. */
    withKey(id) {
      const row = get(id);
      if (!row) return null;
      return { provider: row, key: row.key_ref ? secrets.get(row.key_ref) : null };
    },
    create(input) {
      const v = validate(input);
      v.privacy_mode = resolvePrivacy(v.base_url, v.privacy_mode);
      const t = now();
      try {
        const r = db.prepare(`INSERT INTO providers (name, type, base_url, model, context_length, timeout_ms, privacy_mode,
          created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)`).run(
          v.name, v.type, v.base_url, v.model ?? '', v.context_length ?? null, v.timeout_ms ?? 120000, v.privacy_mode,
          t, t);
        const id = Number(r.lastInsertRowid);
        if (typeof input.api_key === 'string' && input.api_key) setKey(id, input.api_key);
        return publicView(get(id));
      } catch (e) {
        if (/UNIQUE/.test(e.message)) throw new ValidationError('name: already used');
        throw e;
      }
    },
    update(id, input) {
      const row = get(id);
      if (!row) return null;
      const v = validate(input, { partial: true });
      const merged = { ...row, ...v };
      merged.privacy_mode = resolvePrivacy(merged.base_url, v.privacy_mode ?? (
        // Moving a provider from local to remote must not keep 'local'.
        row.privacy_mode === 'local' && !isLoopbackUrl(merged.base_url) ? undefined : row.privacy_mode));
      db.prepare(`UPDATE providers SET name=?, type=?, base_url=?, model=?, context_length=?, timeout_ms=?, privacy_mode=?,
        updated_at=? WHERE id=?`).run(
        merged.name, merged.type, merged.base_url, merged.model, merged.context_length, merged.timeout_ms,
        merged.privacy_mode, now(), id);
      if (input.api_key !== undefined) setKey(id, typeof input.api_key === 'string' ? input.api_key : '');
      return publicView(get(id));
    },
    remove(id) {
      const used = this.roles().filter((r) => r.provider_id === id).map((r) => r.role);
      if (used.length) throw new ValidationError(`in use by role(s): ${used.join(', ')}`);
      const row = get(id);
      if (!row) return false;
      if (row.key_ref) secrets.delete(row.key_ref);
      db.prepare('DELETE FROM role_models WHERE provider_id = ?').run(id);
      db.prepare('DELETE FROM providers WHERE id = ?').run(id);
      return true;
    },
    saveTest(id, result) {
      db.prepare('UPDATE providers SET last_test_json = ? WHERE id = ?').run(JSON.stringify(result), id);
    },
    /** Only roles the app still has: old databases may hold others. */
    roles: () => db.prepare(`SELECT r.role, r.provider_id, r.model, p.name AS provider_name, p.privacy_mode
      FROM role_models r JOIN providers p ON p.id = r.provider_id ORDER BY r.role`).all().filter((r) => ROLES.includes(r.role)),
    setRole(role, providerId, model = '') {
      if (!ROLES.includes(role)) throw new ValidationError(`role: one of ${ROLES.join(', ')}`);
      if (!get(providerId)) throw new ValidationError('provider_id: unknown provider');
      db.prepare(`INSERT INTO role_models (role, provider_id, model, updated_at) VALUES (?,?,?,?)
        ON CONFLICT(role) DO UPDATE SET provider_id = excluded.provider_id, model = excluded.model, updated_at = excluded.updated_at`)
        .run(role, providerId, model, now());
      return { role, provider_id: providerId, model };
    },
    clearRole(role) {
      if (!OPTIONAL_ROLES.includes(role)) throw new ValidationError(`role "${role}" always needs a model`);
      db.prepare('DELETE FROM role_models WHERE role = ?').run(role);
    },
  };
}

/** The -c value from a llama-server profile in config.example.json / config.json. */
function profileContext(server) {
  const i = server.args.indexOf('-c');
  return i >= 0 ? Number(server.args[i + 1]) : null;
}

/** First run: the local model, mapped to every role that needs one. */
export function seedDefaults(repo, cfg) {
  if (repo.list().length) return;
  const llm = repo.create({ name: 'Local LLM (llama.cpp)', type: 'llamacpp', model: 'llm', timeout_ms: 300_000,
    base_url: `http://${cfg.llamaServer.host}:${cfg.servers.llm.port}/v1`, context_length: profileContext(cfg.servers.llm) });
  for (const role of ROLES) if (!OPTIONAL_ROLES.includes(role)) repo.setRole(role, llm.id, 'llm');
}
