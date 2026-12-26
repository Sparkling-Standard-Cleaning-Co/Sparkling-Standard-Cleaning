-- Field issue reporting from the employee workspace. Reports are linked to the
-- assigned appointment and the reporting team member; no customer notification
-- is triggered automatically.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS job_issue_reports (
  id TEXT PRIMARY KEY,
  appointment_id TEXT NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
  team_member_id TEXT REFERENCES team_members(id) ON DELETE SET NULL,
  category TEXT NOT NULL DEFAULT 'general'
    CHECK (category IN ('access','safety','damage','supply','scope','general')),
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','acknowledged','resolved')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_job_issue_reports_appointment
  ON job_issue_reports(appointment_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_job_issue_reports_status
  ON job_issue_reports(status, created_at DESC);
