-- Settings: optional 'escalation' role = the hosted model used for hard questions, only with the user's OK per
-- request. No row means escalation is off: local-only stays the default.
-- SQLite can't alter a CHECK constraint, so the table is rebuilt.
CREATE TABLE role_models_new (
  role        TEXT PRIMARY KEY CHECK (role IN ('chat','deep_job','categorisation','titles','embeddings','reranker','escalation')),
  provider_id INTEGER NOT NULL REFERENCES providers(id) ON DELETE RESTRICT,
  model       TEXT NOT NULL DEFAULT '',
  updated_at  TEXT NOT NULL
);
INSERT INTO role_models_new (role, provider_id, model, updated_at)
  SELECT role, provider_id, model, updated_at FROM role_models;
DROP TABLE role_models;
ALTER TABLE role_models_new RENAME TO role_models;
