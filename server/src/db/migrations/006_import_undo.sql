-- Undo a committed import. The status CHECK can't be altered without rebuilding a table other tables
-- reference, so an undone import becomes 'discarded' with undone_at set; the partial unique index on committed
-- file hashes then lets the same file be imported again.
ALTER TABLE imports ADD COLUMN undone_at TEXT;
ALTER TABLE imports ADD COLUMN undo_note TEXT;
