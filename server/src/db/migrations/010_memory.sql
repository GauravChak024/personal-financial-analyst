-- Long-term memory: facts about the user that every conversation may use. The chat
-- proposes them in the background; nothing is used until the user confirms. `key` is a short topic (tax_regime,
-- salary_account, …): confirming a new fact on a key turns the old confirmed one into `dismissed` history, so at most
-- one fact per key is confirmed (except `other`, which holds unrelated facts). message_id is the answer the proposal
-- is shown under. Facts outlive the conversation they came from.
CREATE TABLE memory_facts (
  id               INTEGER PRIMARY KEY,
  key              TEXT NOT NULL,
  fact             TEXT NOT NULL,
  source           TEXT NOT NULL CHECK (source IN ('stated', 'learned')),
  status           TEXT NOT NULL CHECK (status IN ('proposed', 'confirmed', 'dismissed')),
  conversation_id  TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  message_id       TEXT REFERENCES messages(id) ON DELETE SET NULL,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  confirmed_at     TEXT
);

CREATE UNIQUE INDEX memory_facts_one_confirmed_per_key ON memory_facts(key) WHERE status = 'confirmed' AND key <> 'other';
CREATE INDEX memory_facts_status ON memory_facts(status, conversation_id);
