-- Administrator authentication/session security events and session activity.
-- No plaintext tokens, passwords, IP addresses or user-agent strings are
-- stored; only hashes and event metadata. Additive only.
PRAGMA foreign_keys = ON;

ALTER TABLE admin_sessions ADD COLUMN last_seen_at TEXT;
ALTER TABLE admin_sessions ADD COLUMN device_label TEXT NOT NULL DEFAULT '';
ALTER TABLE customer_portal_sessions ADD COLUMN device_label TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS admin_security_events (
  id TEXT PRIMARY KEY,
  admin_user_id TEXT REFERENCES admin_users(id) ON DELETE SET NULL,
  session_id TEXT REFERENCES admin_sessions(id) ON DELETE SET NULL,
  event TEXT NOT NULL,
  outcome TEXT NOT NULL DEFAULT 'success' CHECK (outcome IN ('success','failed','blocked')),
  device_label TEXT NOT NULL DEFAULT '',
  ip_hash TEXT,
  user_agent_hash TEXT,
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_admin_security_events_user
  ON admin_security_events(admin_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_security_events_created
  ON admin_security_events(created_at DESC);
