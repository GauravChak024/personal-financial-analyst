-- Feedback flywheel. One rating per answer: thumbs up or down, an optional correction.
-- A thumbs-down makes the answer a candidate eval case; a person turns a candidate into a synthetic-safe case
-- (evals/chat/feedback_cases.jsonl, case_id fbNN) or rejects it. Ratings go with their conversation (CASCADE); an
-- accepted case lives on in the case file. The skill and prompt versions on each answer say which text produced it.
CREATE TABLE feedback (
  message_id   TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  rating       TEXT NOT NULL CHECK (rating IN ('up', 'down')),
  correction   TEXT CHECK (correction IS NULL OR length(correction) <= 1000),
  case_status  TEXT NOT NULL DEFAULT 'none' CHECK (case_status IN ('none', 'candidate', 'accepted', 'rejected')),
  case_id      TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
CREATE INDEX feedback_case_status ON feedback(case_status, updated_at);

ALTER TABLE messages ADD COLUMN skill_version TEXT;     -- sha256 prefix of the skill file that answered
ALTER TABLE messages ADD COLUMN prompts_version TEXT;   -- sha256 prefix of the shared prompts + router
