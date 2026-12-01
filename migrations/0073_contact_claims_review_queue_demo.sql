-- Atomic primary-contact claims, manual-approval review queue and owner demo sessions.
-- Additive only. Existing contacts, restrictions, signed documents and financial
-- records are preserved.

CREATE TABLE IF NOT EXISTS customer_primary_contact_claims (
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('email','phone')),
  contact_id TEXT NOT NULL REFERENCES customer_contacts(id) ON DELETE CASCADE,
  claimed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (customer_id, kind)
);

CREATE TABLE IF NOT EXISTS booking_review_requests (
  id TEXT PRIMARY KEY,
  restriction_id TEXT REFERENCES booking_restrictions(id) ON DELETE SET NULL,
  dedupe_key TEXT NOT NULL UNIQUE,
  identifier_type TEXT NOT NULL CHECK (identifier_type IN ('email','phone','address','customer')),
  identifier_hash TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',
  reference TEXT NOT NULL DEFAULT '',
  attempts INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','reviewing','resolved','dismissed')),
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_booking_review_requests_status
  ON booking_review_requests(status, last_seen_at DESC);

CREATE TABLE IF NOT EXISTS demo_sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  admin_user_id TEXT NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  last_seen_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_demo_sessions_expiry
  ON demo_sessions(expires_at, revoked_at);
