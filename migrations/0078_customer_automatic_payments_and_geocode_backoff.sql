-- Customer-level automatic payment preference and bounded recurring geocoding
-- retry state. Existing payment authorizations remain the authorization record;
-- this migration only stores the customer's collection preference and the
-- operational delay between failed location lookups.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS customer_payment_preferences (
  customer_id TEXT PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
  automatic_payments_enabled INTEGER NOT NULL DEFAULT 0 CHECK (automatic_payments_enabled IN (0,1)),
  authorization_id TEXT REFERENCES payment_authorizations(id) ON DELETE SET NULL,
  enabled_at TEXT,
  enabled_by_admin_user_id TEXT REFERENCES admin_users(id) ON DELETE SET NULL,
  disabled_at TEXT,
  disabled_by_admin_user_id TEXT REFERENCES admin_users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_customer_payment_preferences_authorization
  ON customer_payment_preferences(authorization_id);

ALTER TABLE properties ADD COLUMN geocode_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE properties ADD COLUMN geocode_last_attempt_at TEXT;
ALTER TABLE properties ADD COLUMN geocode_next_attempt_at TEXT;
ALTER TABLE properties ADD COLUMN geocode_last_error TEXT NOT NULL DEFAULT '';
