-- Demonstration-session expiry audit state.
ALTER TABLE demo_sessions ADD COLUMN expired_at TEXT;
