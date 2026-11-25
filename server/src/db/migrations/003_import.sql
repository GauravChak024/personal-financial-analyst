-- Statement import. Money is always signed integer paise
-- (negative = money out; on a card, negative = a charge). Dates are ISO 'YYYY-MM-DD'.
-- Category and merchant columns (merchant_id, category_id, category_source, confidence, reason) are left to the categorisation
-- migration, which adds them with real foreign keys once those tables exist.

CREATE TABLE accounts (
  id          INTEGER PRIMARY KEY,
  bank        TEXT NOT NULL,
  type        TEXT NOT NULL CHECK (type IN ('savings','current','credit_card')),
  nickname    TEXT NOT NULL UNIQUE,
  last4       TEXT CHECK (last4 IS NULL OR last4 GLOB '[0-9][0-9][0-9][0-9]'),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

-- A layout profile, keyed by the worker's header fingerprint. verified = 1 once a file read with it passed the
-- reconciliation gate; verified profiles are reused with no LLM call.
CREATE TABLE layout_profiles (
  fingerprint   TEXT PRIMARY KEY,
  profile_json  TEXT NOT NULL,
  verified      INTEGER NOT NULL DEFAULT 0 CHECK (verified IN (0,1)),
  bank_hint     TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

-- One uploaded file. status: needs_review (gate failed or no balance to check: waiting for the user),
-- committed (rows are in transactions), failed (extraction/profile error), discarded (the user dropped it).
-- staged_json holds the parsed rows between upload and commit and is cleared once the import is decided.
CREATE TABLE imports (
  id                  INTEGER PRIMARY KEY,
  account_id          INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  file_hash           TEXT NOT NULL,
  file_name           TEXT,
  layout_fingerprint  TEXT,
  status              TEXT NOT NULL CHECK (status IN ('needs_review','committed','failed','discarded')),
  rows                INTEGER NOT NULL DEFAULT 0,      -- transactions parsed from the file
  rows_added          INTEGER NOT NULL DEFAULT 0,      -- new rows inserted on commit
  rows_duplicate      INTEGER NOT NULL DEFAULT 0,      -- already in app.db (overlapping statements)
  error               TEXT,
  error_code          TEXT,
  report_json         TEXT,                            -- parse + reconciliation report, profile, masked sample
  staged_json         TEXT,
  override_note       TEXT,                            -- set when the user committed past a failed gate
  created_at          TEXT NOT NULL,
  committed_at        TEXT
);
CREATE INDEX imports_account ON imports(account_id, created_at);
-- The same file is committed at most once.
CREATE UNIQUE INDEX imports_committed_file ON imports(file_hash) WHERE status = 'committed';

CREATE TABLE transactions (
  id               INTEGER PRIMARY KEY,
  account_id       INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  import_id        INTEGER NOT NULL REFERENCES imports(id) ON DELETE RESTRICT,
  date             TEXT NOT NULL CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  time             TEXT,                               -- 'HH:MM:SS' when the statement has it
  amount_paise     INTEGER NOT NULL,
  balance_paise    INTEGER,                            -- NULL for exports without a running balance (cards)
  narration        TEXT NOT NULL,
  channel          TEXT,                               -- UPI, NEFT, IMPS, RTGS, NACH, ATM, CARD, …
  counterparty     TEXT,
  upi_handle       TEXT,
  ref              TEXT,
  source_line      INTEGER,                            -- 1-based row in the extracted sheet (evidence)
  txn_hash         TEXT NOT NULL UNIQUE,               -- row-level idempotency
  is_transfer      INTEGER NOT NULL DEFAULT 0 CHECK (is_transfer IN (0,1)),
  transfer_txn_id  INTEGER REFERENCES transactions(id) ON DELETE SET NULL,  -- the matching leg, when found
  created_at       TEXT NOT NULL
);
CREATE INDEX transactions_account_date ON transactions(account_id, date);
CREATE INDEX transactions_date ON transactions(date);
CREATE INDEX transactions_import ON transactions(import_id);
CREATE INDEX transactions_amount ON transactions(amount_paise);
