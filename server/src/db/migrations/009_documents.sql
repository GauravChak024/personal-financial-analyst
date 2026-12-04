-- Knowledge base.
-- Node keeps the system of record: which documents exist, their files, their indexing status, and the background
-- jobs that index them. The index itself (chunks, FTS5, vectors) lives in the Python worker's data/rag/, keyed by
-- documents.id, and can be rebuilt from these files at any time.

-- One document in the knowledge base: an uploaded file or a fetched URL. AUTOINCREMENT so an id is never reused:
-- the worker's index is keyed by it, and a late delete job for an old id must not hit a newer document.
CREATE TABLE documents (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  collection      TEXT NOT NULL CHECK (collection IN ('personal','tax-rules','web-cache')),
  doc_type        TEXT NOT NULL CHECK (doc_type IN ('policy','agreement','certificate','faq','act','circular',
                    'instructions','web_page','other')),
  tax_year        TEXT CHECK (tax_year IS NULL OR tax_year GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
  title           TEXT NOT NULL,
  file_name       TEXT,               -- the uploaded file's name (null for a URL)
  file_path       TEXT,               -- absolute path under data/uploads/docs/ (set right after the row exists)
  source_url      TEXT,               -- the URL it was fetched from (null for an upload)
  mime            TEXT NOT NULL,      -- application/pdf, text/html, text/plain, text/markdown
  size_bytes      INTEGER NOT NULL,
  content_hash    TEXT NOT NULL,      -- sha256 of the stored bytes
  status          TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','ingesting','ready','failed')),
  chunks          INTEGER,
  parents         INTEGER,
  tokens          INTEGER,
  pages           INTEGER,
  embed_model     TEXT,               -- the embedding model its vectors were made with (re-index when it changes)
  warnings_json   TEXT,               -- the worker's warnings from the last ingest
  error           TEXT,
  error_code      TEXT,               -- the worker's code (unsupported_type, password_protected, …)
  watched         INTEGER NOT NULL DEFAULT 0 CHECK (watched IN (0,1)),   -- URL re-checked daily
  last_checked_at TEXT,
  -- First and last day it is in force, both optional. Whether it has expired is worked out from today, never stored.
  valid_from      TEXT CHECK (valid_from IS NULL OR valid_from GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  valid_until     TEXT CHECK (valid_until IS NULL OR valid_until GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE UNIQUE INDEX documents_content ON documents(content_hash, collection);   -- the same file is indexed once
CREATE INDEX documents_status ON documents(status);

-- Background jobs, run one at a time (embeddings are CPU-bound). Higher priority first, then oldest. A job that
-- fails for a passing reason (worker down) goes back to queued with run_after set, at most max-retries times.
CREATE TABLE jobs (
  id            INTEGER PRIMARY KEY,
  type          TEXT NOT NULL CHECK (type IN ('ingest','recheck_url','reindex','delete')),
  status        TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','failed')),
  priority      INTEGER NOT NULL DEFAULT 0,
  progress      INTEGER NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  document_id   INTEGER,            -- the document it is about (no foreign key: a delete job outlives its row)
  payload_json  TEXT NOT NULL DEFAULT '{}',
  result_json   TEXT,
  attempts      INTEGER NOT NULL DEFAULT 0,
  error         TEXT,
  run_after     TEXT,               -- not before this time (retry backoff)
  created_at    TEXT NOT NULL,
  started_at    TEXT,
  finished_at   TEXT
);
CREATE INDEX jobs_queue ON jobs(status, priority DESC, id);
CREATE INDEX jobs_document ON jobs(document_id);
