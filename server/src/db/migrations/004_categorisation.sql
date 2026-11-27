-- Categorisation.
-- Categories are a two-level tree (group → category) with Indian defaults. Three are system categories, found by
-- system_key rather than name so the user can rename them: transfer, card_bill, uncategorised.
-- kind says how a category counts in reports: expense, income, investment, transfer (excluded from spending), other.

CREATE TABLE categories (
  id           INTEGER PRIMARY KEY,
  name         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  parent_id    INTEGER REFERENCES categories(id) ON DELETE RESTRICT,
  kind         TEXT NOT NULL DEFAULT 'expense' CHECK (kind IN ('expense','income','investment','transfer','other')),
  description  TEXT,                       -- also shown to the LLM stage as a hint
  system_key   TEXT UNIQUE CHECK (system_key IS NULL OR system_key IN ('transfer','card_bill','uncategorised')),
  created_at   TEXT NOT NULL
);

-- A rule: every condition that is set must hold (AND). Text conditions are case-insensitive; narration_contains is
-- a plain substring (no regex: nothing to backtrack on untrusted narrations). Lower priority number wins.
CREATE TABLE rules (
  id                 INTEGER PRIMARY KEY,
  category_id        INTEGER NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
  priority           INTEGER NOT NULL DEFAULT 100,
  narration_contains TEXT,
  counterparty       TEXT,
  upi_handle         TEXT,
  channel            TEXT,
  account_id         INTEGER REFERENCES accounts(id) ON DELETE CASCADE,
  direction          TEXT CHECK (direction IS NULL OR direction IN ('debit','credit')),
  min_amount_paise   INTEGER CHECK (min_amount_paise IS NULL OR min_amount_paise >= 0),   -- on the absolute amount
  max_amount_paise   INTEGER CHECK (max_amount_paise IS NULL OR max_amount_paise >= 0),
  origin             TEXT NOT NULL DEFAULT 'user' CHECK (origin IN ('user','fix')),   -- typed in, or saved from a fix
  enabled            INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL,
  CHECK (COALESCE(narration_contains, counterparty, upi_handle, channel, account_id, direction,
                  min_amount_paise, max_amount_paise) IS NOT NULL)
);
CREATE INDEX rules_order ON rules(enabled, priority, id);

-- Your corrections = training data. One label per transaction: the latest fix wins.
CREATE TABLE labels (
  transaction_id  INTEGER PRIMARY KEY REFERENCES transactions(id) ON DELETE CASCADE,
  category_id     INTEGER NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
  labelled_at     TEXT NOT NULL
);
CREATE INDEX labels_category ON labels(category_id);

-- Categoriser versions as reported by the worker's /train (metrics per version). active = the one in use.
CREATE TABLE cat_models (
  version       TEXT PRIMARY KEY,
  metrics_json  TEXT,
  active        INTEGER NOT NULL DEFAULT 0 CHECK (active IN (0,1)),
  promoted      INTEGER NOT NULL DEFAULT 0 CHECK (promoted IN (0,1)),
  reason        TEXT,
  n_labels      INTEGER,
  created_at    TEXT NOT NULL
);

-- Categorisation on each transaction. needs_review = 1: in the review queue (no answer, or below the thresholds).
ALTER TABLE transactions ADD COLUMN category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL;
ALTER TABLE transactions ADD COLUMN category_source TEXT CHECK (category_source IN ('rule','model','llm','user'));
ALTER TABLE transactions ADD COLUMN confidence REAL;
ALTER TABLE transactions ADD COLUMN reason TEXT;
ALTER TABLE transactions ADD COLUMN rule_id INTEGER REFERENCES rules(id) ON DELETE SET NULL;
ALTER TABLE transactions ADD COLUMN model_version TEXT;
ALTER TABLE transactions ADD COLUMN needs_review INTEGER NOT NULL DEFAULT 0 CHECK (needs_review IN (0,1));
ALTER TABLE transactions ADD COLUMN categorised_at TEXT;
CREATE INDEX transactions_category ON transactions(category_id);
CREATE INDEX transactions_review ON transactions(needs_review, category_source);

-- The agent's read-only view of transactions (section 10), with category names.
CREATE VIEW v_transactions AS
SELECT t.id, t.date, t.time, a.nickname AS account, a.bank, a.type AS account_type, t.amount_paise, t.balance_paise,
       t.narration, t.channel, t.counterparty, t.upi_handle, t.ref, t.is_transfer,
       c.name AS category, g.name AS category_group, c.kind AS category_kind,
       t.category_source, t.confidence, t.reason, t.needs_review
FROM transactions t
JOIN accounts a ON a.id = t.account_id
LEFT JOIN categories c ON c.id = t.category_id
LEFT JOIN categories g ON g.id = c.parent_id;

-- ── Indian defaults ─────────────────────────────────────────────────
INSERT INTO categories (name, kind, description, created_at) VALUES
  ('Food & drink', 'expense', NULL, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('Home', 'expense', NULL, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('Bills & subscriptions', 'expense', NULL, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('Transport', 'expense', NULL, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('Shopping & lifestyle', 'expense', NULL, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('Health', 'expense', NULL, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('Family & education', 'expense', NULL, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('Loans', 'expense', NULL, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('Taxes & charges', 'expense', NULL, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('Investments & savings', 'investment', NULL, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('Income', 'income', NULL, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('Money movement', 'transfer', 'Money between your own accounts; not spending', strftime('%Y-%m-%dT%H:%M:%fZ','now'));

INSERT INTO categories (name, parent_id, kind, description, system_key, created_at)
SELECT d.name, (SELECT id FROM categories p WHERE p.name = d.parent), d.kind, d.description, d.system_key,
       strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM (
  SELECT 'Food delivery' AS name, 'Food & drink' AS parent, 'expense' AS kind, 'Swiggy, Zomato and other delivered food orders' AS description, NULL AS system_key
  UNION ALL SELECT 'Restaurants', 'Food & drink', 'expense', 'Eating out: restaurants, cafes, bars', NULL
  UNION ALL SELECT 'Groceries', 'Food & drink', 'expense', 'Supermarkets, kirana, DMart, BigBasket, Instamart, Blinkit', NULL
  UNION ALL SELECT 'Rent', 'Home', 'expense', 'House rent to a landlord', NULL
  UNION ALL SELECT 'Maintenance & society', 'Home', 'expense', 'Society maintenance, repairs, household help', NULL
  UNION ALL SELECT 'Electricity & utilities', 'Bills & subscriptions', 'expense', 'Electricity, water, piped gas, LPG cylinder', NULL
  UNION ALL SELECT 'Mobile & internet', 'Bills & subscriptions', 'expense', 'Mobile recharge and bills, broadband, DTH', NULL
  UNION ALL SELECT 'Subscriptions', 'Bills & subscriptions', 'expense', 'Recurring digital services: Netflix, Spotify, Prime, apps', NULL
  UNION ALL SELECT 'Fuel', 'Transport', 'expense', 'Petrol, diesel, CNG at a fuel pump', NULL
  UNION ALL SELECT 'Cab & auto', 'Transport', 'expense', 'Uber, Ola, Rapido, auto-rickshaw', NULL
  UNION ALL SELECT 'Public transport & tolls', 'Transport', 'expense', 'Metro, bus, local train, FASTag tolls, parking', NULL
  UNION ALL SELECT 'Travel', 'Transport', 'expense', 'Flights, trains (IRCTC), hotels, holidays', NULL
  UNION ALL SELECT 'Shopping', 'Shopping & lifestyle', 'expense', 'Amazon, Flipkart, Myntra, clothes, electronics', NULL
  UNION ALL SELECT 'Entertainment', 'Shopping & lifestyle', 'expense', 'Movies, events, games', NULL
  UNION ALL SELECT 'Personal care', 'Shopping & lifestyle', 'expense', 'Salon, grooming, cosmetics', NULL
  UNION ALL SELECT 'Insurance-Health', 'Health', 'expense', 'Health insurance premium (section 80D)', NULL
  UNION ALL SELECT 'Medical', 'Health', 'expense', 'Doctors, hospitals, pharmacy, diagnostics', NULL
  UNION ALL SELECT 'Education', 'Family & education', 'expense', 'School and college fees, courses, books', NULL
  UNION ALL SELECT 'Gifts & donations', 'Family & education', 'expense', 'Gifts, donations (section 80G)', NULL
  UNION ALL SELECT 'EMI', 'Loans', 'expense', 'Home, car, personal loan EMIs', NULL
  UNION ALL SELECT 'Bank charges', 'Taxes & charges', 'expense', 'Bank and card fees, charges, GST on charges, penalties', NULL
  UNION ALL SELECT 'Taxes', 'Taxes & charges', 'expense', 'Income tax, advance tax, property tax', NULL
  UNION ALL SELECT 'Tax-saving investments', 'Investments & savings', 'investment', 'ELSS SIP, PPF, NPS, life insurance premium (section 80C)', NULL
  UNION ALL SELECT 'Investments', 'Investments & savings', 'investment', 'Mutual funds, stocks, fixed and recurring deposits', NULL
  UNION ALL SELECT 'Salary', 'Income', 'income', 'Salary credited by an employer', NULL
  UNION ALL SELECT 'Interest', 'Income', 'income', 'Savings and deposit interest', NULL
  UNION ALL SELECT 'Refunds & cashback', 'Income', 'income', 'Refunds, reversals, cashback', NULL
  UNION ALL SELECT 'Other income', 'Income', 'income', 'Dividends, money received from others', NULL
  UNION ALL SELECT 'Cash', NULL, 'expense', 'ATM and cash withdrawals', NULL
  UNION ALL SELECT 'Transfer', 'Money movement', 'transfer', 'Between your own accounts', 'transfer'
  UNION ALL SELECT 'Credit card bill', 'Money movement', 'transfer', 'Paying your own credit card bill', 'card_bill'
  UNION ALL SELECT 'Uncategorised', NULL, 'other', 'Nothing else fits', 'uncategorised'
) d;
