-- Atomic accidental-duplicate protection for employment applications.
--
-- The server computes a stable fingerprint from the submitted application
-- (including resume content hash). The same fingerprint may only exist once
-- per UTC calendar day; a returning applicant with updated information or a
-- genuinely new application receives a different fingerprint. Existing rows
-- are intentionally excluded (empty fingerprint) and are never modified.

ALTER TABLE career_applications ADD COLUMN submission_fingerprint TEXT NOT NULL DEFAULT '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_career_applications_daily_fingerprint
  ON career_applications(submission_fingerprint, date(created_at))
  WHERE submission_fingerprint <> '';