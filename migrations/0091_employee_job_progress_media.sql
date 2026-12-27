-- Employee field job progress and attributed before/after job photos.
-- Additive only: existing checklists, timekeeping, payroll, job_media rows and
-- appointment records are preserved unchanged.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS employee_job_progress (
  id TEXT PRIMARY KEY,
  appointment_id TEXT NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
  team_member_id TEXT NOT NULL REFERENCES team_members(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress','completed')),
  started_at TEXT NOT NULL,
  completed_at TEXT,
  completion_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (appointment_id, team_member_id)
);

CREATE INDEX IF NOT EXISTS idx_employee_job_progress_appointment
  ON employee_job_progress(appointment_id, status);

ALTER TABLE job_media ADD COLUMN uploaded_by_team_member_id TEXT REFERENCES team_members(id) ON DELETE SET NULL;
ALTER TABLE job_media ADD COLUMN caption TEXT NOT NULL DEFAULT '';
ALTER TABLE job_media ADD COLUMN captured_at TEXT;

CREATE INDEX IF NOT EXISTS idx_job_media_appointment_kind
  ON job_media(appointment_id, kind, created_at DESC);
