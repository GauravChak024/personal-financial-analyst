-- Tax and investments.
-- Document imports (CAS, broker tax P&L, Form 16), mutual-fund transactions, capital-gains lots (the engine's input,
-- with the engine's classification stored next to it so the agent can read it with SQL), holdings, tax documents,
-- the user's tax profile per year and the rules packs they approved. Money is integer paise; dates YYYY-MM-DD.

-- One uploaded document. A file hash may be imported once (failed attempts don't block a retry).
CREATE TABLE investment_imports (
  id            INTEGER PRIMARY KEY,
  kind          TEXT NOT NULL CHECK (kind IN ('cas','broker_pnl','form16')),
  file_hash     TEXT NOT NULL,
  file_name     TEXT,
  status        TEXT NOT NULL CHECK (status IN ('committed','needs_review','failed')),
  totals_json   TEXT,               -- totals the document states (and the engine's own, for the check)
  checks_json   TEXT,               -- [{name, ok, detail}] — any failed check → needs_review
  meta_json     TEXT,               -- worker extras: statement period, P&L layout profile (reused next time), warnings
  review_note   TEXT,               -- why the user accepted a needs_review import
  error         TEXT,
  error_code    TEXT,
  created_at    TEXT NOT NULL
);
CREATE UNIQUE INDEX investment_imports_file ON investment_imports(file_hash) WHERE status <> 'failed';

-- Mutual-fund transactions from CAS files; overlapping statements add no duplicates (txn_hash).
CREATE TABLE mf_transactions (
  id                  INTEGER PRIMARY KEY,
  import_id           INTEGER NOT NULL REFERENCES investment_imports(id) ON DELETE CASCADE,
  folio               TEXT NOT NULL,
  amc                 TEXT,
  scheme              TEXT NOT NULL,
  isin                TEXT,
  amfi_code           TEXT,
  asset_class         TEXT NOT NULL,
  asset_class_source  TEXT,
  date                TEXT NOT NULL CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  type                TEXT NOT NULL CHECK (type IN ('purchase','redemption','switch_in','switch_out',
                        'dividend_reinvest','stamp_duty','stt','other')),
  units               REAL,
  nav                 REAL,
  amount_paise        INTEGER,
  nav_2018_01_31      REAL,               -- the scheme's NAV on 31 Jan 2018 (grandfathering FMV per unit), if known
  txn_hash            TEXT NOT NULL UNIQUE,
  created_at          TEXT NOT NULL
);
CREATE INDEX mf_transactions_scheme ON mf_transactions(folio, isin, date);

-- Capital-gains lots: from a broker P&L directly (source 'broker_pnl') or from MF FIFO matching (source 'mf_fifo',
-- rebuilt from mf_transactions after each CAS import). term/head/section/gain are the engine's classification with
-- the rules pack named in classified_with; NULL until a pack for the sell date's year is approved.
CREATE TABLE cg_lots (
  id                INTEGER PRIMARY KEY,
  source            TEXT NOT NULL CHECK (source IN ('broker_pnl','mf_fifo')),
  import_id         INTEGER REFERENCES investment_imports(id) ON DELETE CASCADE,
  asset_class       TEXT NOT NULL,
  isin              TEXT,
  name              TEXT,
  folio             TEXT,
  buy_date          TEXT NOT NULL,
  sell_date         TEXT NOT NULL,
  tax_year          TEXT NOT NULL,          -- the sell date's tax year, e.g. 2025-26
  units             REAL NOT NULL,
  cost_paise        INTEGER NOT NULL,
  proceeds_paise    INTEGER NOT NULL,
  fmv_2018_paise    INTEGER,
  expenses_paise    INTEGER NOT NULL DEFAULT 0,
  term              TEXT CHECK (term IN ('short','long')),
  head              TEXT CHECK (head IN ('stcg_111a','ltcg_112a','stcg_slab','ltcg_other')),
  section           TEXT,
  rate_pct          REAL,                   -- NULL = slab rate
  cost_used_paise   INTEGER,                -- after grandfathering
  gain_paise        INTEGER,
  classified_with   TEXT,                   -- "<tax year>@<pack hash prefix>"
  note              TEXT,                   -- why a lot couldn't be classified, grandfathering applied, …
  created_at        TEXT NOT NULL
);
CREATE INDEX cg_lots_year ON cg_lots(tax_year);

-- Holdings per CAS statement (v_holdings shows the latest). cost_paise: open FIFO lots' cost, when known.
CREATE TABLE holdings (
  id               INTEGER PRIMARY KEY,
  import_id        INTEGER NOT NULL REFERENCES investment_imports(id) ON DELETE CASCADE,
  folio            TEXT NOT NULL,
  amc              TEXT,
  scheme           TEXT NOT NULL,
  isin             TEXT,
  asset_class      TEXT,
  units            REAL NOT NULL,
  valuation_paise  INTEGER,
  cost_paise       INTEGER,
  as_of            TEXT NOT NULL
);

-- Tax documents read by the worker (Form 16 today): the fields as read and the code's sum checks.
CREATE TABLE tax_docs (
  id           INTEGER PRIMARY KEY,
  import_id    INTEGER NOT NULL REFERENCES investment_imports(id) ON DELETE CASCADE,
  type         TEXT NOT NULL CHECK (type IN ('form16')),
  tax_year     TEXT NOT NULL,
  fields_json  TEXT NOT NULL,
  checks_json  TEXT NOT NULL,
  created_at   TEXT NOT NULL
);
CREATE INDEX tax_docs_year ON tax_docs(tax_year);

-- What the user tells us per tax year: age band, preferred regime and manual inputs (a partial calc input, rupees).
CREATE TABLE tax_profile (
  tax_year           TEXT PRIMARY KEY,
  age_band           TEXT NOT NULL DEFAULT 'below_60' CHECK (age_band IN ('below_60','60_to_80','80_plus')),
  regime_preference  TEXT CHECK (regime_preference IS NULL OR regime_preference IN ('new','old')),
  manual_json        TEXT NOT NULL DEFAULT '{}',
  updated_at         TEXT NOT NULL
);

-- Rules packs the user approved, by file hash: an edited file is pending again until its golden tests pass.
CREATE TABLE rules_packs (
  tax_year      TEXT NOT NULL,
  file_hash     TEXT NOT NULL,
  approved_at   TEXT,
  tests_passed  INTEGER NOT NULL DEFAULT 0,
  tests_total   INTEGER NOT NULL DEFAULT 0,
  results_json  TEXT,                  -- the last test run: [{name, ok, diffs}]
  PRIMARY KEY (tax_year, file_hash)
);

-- ── Views for the agent (run_sql) ───────────────────────────────────────────────────────────────────────────────
-- One row per capital-gains lot with the engine's classification (term, head, section, gain after grandfathering).
-- Set-off and the 112A exemption are per year, not per lot: use the capital_gains tool for taxable totals.
CREATE VIEW v_capital_gains AS
SELECT l.id, l.tax_year, l.source, l.asset_class, l.name, l.isin, l.folio, l.buy_date, l.sell_date, l.units,
       l.cost_paise, l.cost_used_paise, l.proceeds_paise, l.expenses_paise, l.gain_paise, l.term, l.head, l.section,
       l.rate_pct, l.note
FROM cg_lots l LEFT JOIN investment_imports i ON i.id = l.import_id
WHERE l.import_id IS NULL OR i.status = 'committed';

-- Holdings as of the latest committed CAS (older statements' rows stay in holdings but are not shown), with the
-- unrealised gain where the FIFO cost is known.
CREATE VIEW v_holdings AS
SELECT h.folio, h.amc, h.scheme, h.isin, h.asset_class, h.units, h.valuation_paise, h.cost_paise,
       CASE WHEN h.cost_paise IS NOT NULL AND h.valuation_paise IS NOT NULL
            THEN h.valuation_paise - h.cost_paise END AS unrealised_paise,
       h.as_of
FROM holdings h
WHERE h.import_id = (SELECT h2.import_id FROM holdings h2 JOIN investment_imports i2 ON i2.id = h2.import_id
                     WHERE i2.status = 'committed' ORDER BY h2.as_of DESC, h2.import_id DESC LIMIT 1);
