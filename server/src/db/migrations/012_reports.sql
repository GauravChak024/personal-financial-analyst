-- The year review. It keeps its state per section, so a restart carries on at the next unfinished one.
CREATE TABLE reports (
  id            INTEGER PRIMARY KEY,
  kind          TEXT NOT NULL DEFAULT 'year_review' CHECK (kind IN ('year_review')),
  tax_year      TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('queued', 'running', 'done', 'failed', 'cancelled')),
  progress      INTEGER NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  stage         TEXT,
  sections_json TEXT NOT NULL DEFAULT '[]',
  report_md     TEXT,
  error         TEXT,
  model         TEXT,
  created_at    TEXT NOT NULL,
  started_at    TEXT,
  finished_at   TEXT
);
CREATE INDEX reports_status ON reports(status, id);
