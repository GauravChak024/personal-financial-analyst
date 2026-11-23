-- Model providers and the model used for each role.
CREATE TABLE providers (
  id              INTEGER PRIMARY KEY,
  name            TEXT NOT NULL UNIQUE,
  type            TEXT NOT NULL CHECK (type IN ('llamacpp','ollama','vllm','openai_compatible')),
  base_url        TEXT NOT NULL,
  model           TEXT NOT NULL DEFAULT '',
  context_length  INTEGER,
  timeout_ms      INTEGER NOT NULL DEFAULT 120000,
  privacy_mode    TEXT NOT NULL CHECK (privacy_mode IN ('local','aggregates','raw_rows')),
  key_ref         TEXT,               -- Windows Credential Manager account name, never the key
  key_last4       TEXT,
  last_test_json  TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE TABLE role_models (
  role        TEXT PRIMARY KEY CHECK (role IN ('chat','deep_job','categorisation','titles','embeddings','reranker')),
  provider_id INTEGER NOT NULL REFERENCES providers(id) ON DELETE RESTRICT,
  model       TEXT NOT NULL DEFAULT '',
  updated_at  TEXT NOT NULL
);
