-- Answer cache: a repeat of a question is answered from the stored message while nothing it could
-- depend on has changed. data_version counts every change to the data the chat tools read; triggers bump it, so no
-- code path that writes these tables can forget to. (A later migration that rebuilds one of them must re-create its
-- triggers: server/test/answer-cache.test.js checks each table.)
CREATE TABLE data_version (
  id       INTEGER PRIMARY KEY CHECK (id = 1),
  version  INTEGER NOT NULL
);
INSERT INTO data_version (id, version) VALUES (1, 1);

CREATE TRIGGER dv_accounts_i AFTER INSERT ON accounts BEGIN UPDATE data_version SET version = version + 1; END;
CREATE TRIGGER dv_accounts_u AFTER UPDATE ON accounts BEGIN UPDATE data_version SET version = version + 1; END;
CREATE TRIGGER dv_accounts_d AFTER DELETE ON accounts BEGIN UPDATE data_version SET version = version + 1; END;
CREATE TRIGGER dv_transactions_i AFTER INSERT ON transactions BEGIN UPDATE data_version SET version = version + 1; END;
CREATE TRIGGER dv_transactions_u AFTER UPDATE ON transactions BEGIN UPDATE data_version SET version = version + 1; END;
CREATE TRIGGER dv_transactions_d AFTER DELETE ON transactions BEGIN UPDATE data_version SET version = version + 1; END;
CREATE TRIGGER dv_categories_i AFTER INSERT ON categories BEGIN UPDATE data_version SET version = version + 1; END;
CREATE TRIGGER dv_categories_u AFTER UPDATE ON categories BEGIN UPDATE data_version SET version = version + 1; END;
CREATE TRIGGER dv_categories_d AFTER DELETE ON categories BEGIN UPDATE data_version SET version = version + 1; END;
CREATE TRIGGER dv_mf_transactions_i AFTER INSERT ON mf_transactions BEGIN UPDATE data_version SET version = version + 1; END;
CREATE TRIGGER dv_mf_transactions_u AFTER UPDATE ON mf_transactions BEGIN UPDATE data_version SET version = version + 1; END;
CREATE TRIGGER dv_mf_transactions_d AFTER DELETE ON mf_transactions BEGIN UPDATE data_version SET version = version + 1; END;
CREATE TRIGGER dv_cg_lots_i AFTER INSERT ON cg_lots BEGIN UPDATE data_version SET version = version + 1; END;
CREATE TRIGGER dv_cg_lots_u AFTER UPDATE ON cg_lots BEGIN UPDATE data_version SET version = version + 1; END;
CREATE TRIGGER dv_cg_lots_d AFTER DELETE ON cg_lots BEGIN UPDATE data_version SET version = version + 1; END;
CREATE TRIGGER dv_holdings_i AFTER INSERT ON holdings BEGIN UPDATE data_version SET version = version + 1; END;
CREATE TRIGGER dv_holdings_u AFTER UPDATE ON holdings BEGIN UPDATE data_version SET version = version + 1; END;
CREATE TRIGGER dv_holdings_d AFTER DELETE ON holdings BEGIN UPDATE data_version SET version = version + 1; END;
CREATE TRIGGER dv_tax_docs_i AFTER INSERT ON tax_docs BEGIN UPDATE data_version SET version = version + 1; END;
CREATE TRIGGER dv_tax_docs_u AFTER UPDATE ON tax_docs BEGIN UPDATE data_version SET version = version + 1; END;
CREATE TRIGGER dv_tax_docs_d AFTER DELETE ON tax_docs BEGIN UPDATE data_version SET version = version + 1; END;
CREATE TRIGGER dv_tax_profile_i AFTER INSERT ON tax_profile BEGIN UPDATE data_version SET version = version + 1; END;
CREATE TRIGGER dv_tax_profile_u AFTER UPDATE ON tax_profile BEGIN UPDATE data_version SET version = version + 1; END;
CREATE TRIGGER dv_tax_profile_d AFTER DELETE ON tax_profile BEGIN UPDATE data_version SET version = version + 1; END;
CREATE TRIGGER dv_rules_packs_i AFTER INSERT ON rules_packs BEGIN UPDATE data_version SET version = version + 1; END;
CREATE TRIGGER dv_rules_packs_u AFTER UPDATE ON rules_packs BEGIN UPDATE data_version SET version = version + 1; END;
CREATE TRIGGER dv_rules_packs_d AFTER DELETE ON rules_packs BEGIN UPDATE data_version SET version = version + 1; END;
-- documents: not last_checked_at (a watched page checked daily with no change keeps the cache).
CREATE TRIGGER dv_documents_i AFTER INSERT ON documents BEGIN UPDATE data_version SET version = version + 1; END;
CREATE TRIGGER dv_documents_u AFTER UPDATE OF collection, doc_type, tax_year, title, content_hash, status, embed_model ON documents
  BEGIN UPDATE data_version SET version = version + 1; END;
CREATE TRIGGER dv_documents_d AFTER DELETE ON documents BEGIN UPDATE data_version SET version = version + 1; END;

-- One row per distinct question (normalised, with the thinking choice). context: a hash of everything else the answer
-- depends on (data version, today, model, memory facts, code); a row with another context is stale and is replaced.
CREATE TABLE answer_cache (
  question    TEXT PRIMARY KEY,
  context     TEXT NOT NULL,
  message_id  TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  hits        INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  last_hit_at TEXT
);
CREATE INDEX answer_cache_message ON answer_cache(message_id);

ALTER TABLE messages ADD COLUMN cached_from TEXT;   -- the answer this one was copied from (NULL = answered live)
