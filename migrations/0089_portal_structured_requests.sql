-- Structured customer-portal request details and administrative resolution.
-- Additive columns only; every existing request row is preserved unchanged.
PRAGMA foreign_keys = ON;

ALTER TABLE customer_portal_requests ADD COLUMN details_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE customer_portal_requests ADD COLUMN resolved_at TEXT;
ALTER TABLE customer_portal_requests ADD COLUMN resolved_by_admin_user_id TEXT REFERENCES admin_users(id) ON DELETE SET NULL;
ALTER TABLE customer_portal_requests ADD COLUMN resolution_note TEXT NOT NULL DEFAULT '';
ALTER TABLE customer_portal_requests ADD COLUMN customer_visible_resolution TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_portal_requests_status
  ON customer_portal_requests(status, created_at DESC);
