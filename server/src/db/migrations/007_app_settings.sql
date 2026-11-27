-- App-wide settings the user edits in the UI, one JSON value per key. First key: owner_names (your name as banks
-- print it), which the categoriser uses to treat money to or from your own name as a transfer.
CREATE TABLE app_settings (
  key         TEXT PRIMARY KEY,
  value_json  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
