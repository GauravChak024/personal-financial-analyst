-- Chat v1.
-- Conversations and messages (searchable with FTS5), evidence (every tool result stored once, in full, and referred
-- to by ID), traces (one row per LLM call), and the views the agent may read with run_sql.
-- IDs are text with a prefix (c_, m_, e_) so they read well in logs and in the agent's events.

CREATE TABLE conversations (
  id            TEXT PRIMARY KEY CHECK (id GLOB 'c_*'),
  title         TEXT NOT NULL DEFAULT 'New conversation',
  title_source  TEXT NOT NULL DEFAULT 'auto' CHECK (title_source IN ('auto','user')),   -- 'user': never overwritten
  pinned        INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0,1)),
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX conversations_order ON conversations(pinned DESC, updated_at DESC);

-- seq is the integer rowid the FTS index points at; id is the public ID.
-- An assistant message is created as 'streaming' before the agent runs, so evidence can point at it.
CREATE TABLE messages (
  seq                     INTEGER PRIMARY KEY,
  id                      TEXT NOT NULL UNIQUE CHECK (id GLOB 'm_*'),
  conversation_id         TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role                    TEXT NOT NULL CHECK (role IN ('user','assistant')),
  content                 TEXT NOT NULL DEFAULT '',
  status                  TEXT NOT NULL DEFAULT 'done' CHECK (status IN ('streaming','done','error','aborted')),
  thinking_requested      INTEGER CHECK (thinking_requested IS NULL OR thinking_requested IN (0,1)),
  skill                   TEXT,
  model                   TEXT,
  thinking                INTEGER CHECK (thinking IS NULL OR thinking IN (0,1)),
  budget_exhausted        INTEGER CHECK (budget_exhausted IS NULL OR budget_exhausted IN (0,1)),
  data_left_laptop        INTEGER CHECK (data_left_laptop IS NULL OR data_left_laptop IN (0,1)),
  tool_calls_json         TEXT,      -- [{id, name, args, evidence_id, summary}]
  evidence_ids_json       TEXT,      -- the evidence the final answer cites
  unverified_numbers_json TEXT,      -- numbers the agent could not find in this turn's tool results
  error_code              TEXT,
  error                   TEXT,
  created_at              TEXT NOT NULL,
  finished_at             TEXT
);
CREATE INDEX messages_conversation ON messages(conversation_id, seq);

CREATE VIRTUAL TABLE messages_fts USING fts5(content, content='messages', content_rowid='seq',
  tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER messages_fts_insert AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts(rowid, content) VALUES (new.seq, new.content);
END;
CREATE TRIGGER messages_fts_delete AFTER DELETE ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, content) VALUES ('delete', old.seq, old.content);
END;
CREATE TRIGGER messages_fts_update AFTER UPDATE OF content ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, content) VALUES ('delete', old.seq, old.content);
  INSERT INTO messages_fts(rowid, content) VALUES (new.seq, new.content);
END;

-- One tool call's full result: the model sees a short, capped version; the evidence panel shows all of it.
-- conversation_id/message_id come from the agent's x-pfa-* headers; NULL for outside MCP clients.
CREATE TABLE evidence (
  id               TEXT PRIMARY KEY CHECK (id GLOB 'e_*'),
  conversation_id  TEXT REFERENCES conversations(id) ON DELETE CASCADE,
  message_id       TEXT REFERENCES messages(id) ON DELETE CASCADE,
  tool             TEXT NOT NULL,
  args_json        TEXT NOT NULL,
  sql              TEXT,             -- run_sql: the statement as run
  result_json      TEXT NOT NULL,    -- the full result
  row_count        INTEGER,
  error            TEXT,
  ms               INTEGER,
  client           TEXT NOT NULL DEFAULT 'agent' CHECK (client IN ('agent','outside')),
  created_at       TEXT NOT NULL
);
CREATE INDEX evidence_message ON evidence(message_id);

-- One LLM call. Kept when a conversation is deleted (the links are cleared), so token and latency history stays.
CREATE TABLE traces (
  id                 INTEGER PRIMARY KEY,
  conversation_id    TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  message_id         TEXT REFERENCES messages(id) ON DELETE SET NULL,
  kind               TEXT NOT NULL DEFAULT 'chat',
  provider           TEXT,
  model              TEXT,
  prompt_tokens      INTEGER,
  completion_tokens  INTEGER,
  cache_tokens       INTEGER,
  ttft_ms            INTEGER,
  total_ms           INTEGER,
  tool_calls         INTEGER,
  outcome            TEXT,
  created_at         TEXT NOT NULL
);
CREATE INDEX traces_created ON traces(created_at);

-- ── Views for the agent (the only things run_sql may read, with v_transactions) ──────────────────────────
-- Spend per month and category. Every month from the first to the last month with data is present for every
-- category (zero-filled), so "monthly trend" queries need no gap handling. Money between your own accounts
-- (transfers, card-bill payments: kind 'transfer') is left out. Uncategorised rows count under 'Uncategorised'.
CREATE VIEW v_monthly_category AS
WITH RECURSIVE
  bounds AS (SELECT substr(MIN(date), 1, 7) AS lo, substr(MAX(date), 1, 7) AS hi FROM transactions),
  months(month) AS (
    SELECT lo FROM bounds WHERE lo IS NOT NULL
    UNION ALL
    SELECT strftime('%Y-%m', month || '-01', '+1 month') FROM months, bounds WHERE month < hi
  ),
  leaf AS (
    SELECT c.id, c.name, COALESCE(p.name, c.name) AS grp, c.kind
    FROM categories c LEFT JOIN categories p ON p.id = c.parent_id
    WHERE c.kind <> 'transfer' AND NOT EXISTS (SELECT 1 FROM categories k WHERE k.parent_id = c.id)
  ),
  agg AS (
    SELECT substr(t.date, 1, 7) AS month,
           COALESCE(t.category_id, (SELECT id FROM categories WHERE system_key = 'uncategorised')) AS category_id,
           SUM(CASE WHEN t.amount_paise < 0 THEN -t.amount_paise ELSE 0 END) AS out_paise,
           SUM(CASE WHEN t.amount_paise > 0 THEN t.amount_paise ELSE 0 END) AS in_paise,
           COUNT(*) AS n
    FROM transactions t LEFT JOIN categories c ON c.id = t.category_id
    WHERE t.is_transfer = 0 AND COALESCE(c.kind, 'other') <> 'transfer'
    GROUP BY 1, 2
  )
SELECT m.month, leaf.name AS category, leaf.grp AS category_group, leaf.kind AS category_kind,
       COALESCE(agg.out_paise, 0) AS out_paise, COALESCE(agg.in_paise, 0) AS in_paise, COALESCE(agg.n, 0) AS count
FROM months m CROSS JOIN leaf
LEFT JOIN agg ON agg.month = m.month AND agg.category_id = leaf.id;

-- Spend per counterparty (merchant or person) and category, transfers left out.
CREATE VIEW v_merchants AS
SELECT t.counterparty, COALESCE(c.name, 'Uncategorised') AS category, COUNT(*) AS count,
       SUM(CASE WHEN t.amount_paise < 0 THEN -t.amount_paise ELSE 0 END) AS out_paise,
       SUM(CASE WHEN t.amount_paise > 0 THEN t.amount_paise ELSE 0 END) AS in_paise,
       MIN(t.date) AS first_date, MAX(t.date) AS last_date
FROM transactions t LEFT JOIN categories c ON c.id = t.category_id
WHERE t.counterparty IS NOT NULL AND t.counterparty <> '' AND t.is_transfer = 0 AND COALESCE(c.kind, 'other') <> 'transfer'
GROUP BY t.counterparty, t.category_id;

-- Accounts with their data range and latest printed balance (NULL for card exports without a running balance).
CREATE VIEW v_accounts AS
SELECT a.id, a.bank, a.type, a.nickname, a.last4,
       (SELECT MIN(date) FROM transactions WHERE account_id = a.id) AS first_date,
       (SELECT MAX(date) FROM transactions WHERE account_id = a.id) AS last_date,
       (SELECT COUNT(*) FROM transactions WHERE account_id = a.id) AS transaction_count,
       (SELECT balance_paise FROM transactions WHERE account_id = a.id AND balance_paise IS NOT NULL
         ORDER BY date DESC, id DESC LIMIT 1) AS balance_paise,
       (SELECT date FROM transactions WHERE account_id = a.id AND balance_paise IS NOT NULL
         ORDER BY date DESC, id DESC LIMIT 1) AS balance_date
FROM accounts a;
