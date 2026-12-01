-- Customer contact multiplicity and owner-controlled booking restrictions.
--
-- customer_contacts previously allowed only one customer per email/phone.
-- Shared family telephones and shared office emails are legitimate. The new
-- uniqueness is per customer so the same contact is never duplicated on one
-- record, while different customers remain distinct and are never merged by
-- phone alone.
--
-- All existing contacts are copied unchanged. Restrictions are additive and
-- do not alter existing reservations, agreements, gifts or payments.

CREATE TABLE customer_contacts_new (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('email','phone')),
  value TEXT NOT NULL,
  normalized_value TEXT NOT NULL,
  is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0,1)),
  verified_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (customer_id, kind, normalized_value)
);

INSERT INTO customer_contacts_new
  (id, customer_id, kind, value, normalized_value, is_primary, verified_at, created_at)
SELECT id, customer_id, kind, value, normalized_value, is_primary, verified_at, created_at
FROM customer_contacts;

DROP TABLE customer_contacts;

ALTER TABLE customer_contacts_new RENAME TO customer_contacts;

CREATE INDEX IF NOT EXISTS idx_customer_contacts_customer
  ON customer_contacts(customer_id);
CREATE INDEX IF NOT EXISTS idx_customer_contacts_lookup
  ON customer_contacts(kind, normalized_value);

CREATE TABLE IF NOT EXISTS booking_restrictions (
  id TEXT PRIMARY KEY,
  branch_id TEXT REFERENCES branches(id) ON DELETE SET NULL,
  identifier_type TEXT NOT NULL CHECK (identifier_type IN ('email','phone','address','customer')),
  identifier_normalized TEXT NOT NULL DEFAULT '',
  identifier_display TEXT NOT NULL DEFAULT '',
  customer_id TEXT REFERENCES customers(id) ON DELETE SET NULL,
  property_id TEXT REFERENCES properties(id) ON DELETE SET NULL,
  restriction_type TEXT NOT NULL CHECK (restriction_type IN ('temporary','permanent','manual_approval','online_prohibited')),
  reason_internal TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','released')),
  expires_at TEXT,
  created_by_admin_user_id TEXT REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  released_by_admin_user_id TEXT REFERENCES admin_users(id) ON DELETE SET NULL,
  released_at TEXT,
  release_reason TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_booking_restrictions_lookup
  ON booking_restrictions(identifier_type, identifier_normalized, status, expires_at);
CREATE INDEX IF NOT EXISTS idx_booking_restrictions_customer
  ON booking_restrictions(customer_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS booking_restriction_overrides (
  id TEXT PRIMARY KEY,
  restriction_id TEXT REFERENCES booking_restrictions(id) ON DELETE CASCADE,
  identifier_type TEXT NOT NULL CHECK (identifier_type IN ('email','phone','address','customer')),
  identifier_normalized TEXT NOT NULL DEFAULT '',
  reason_internal TEXT NOT NULL DEFAULT '',
  expires_at TEXT NOT NULL,
  created_by_admin_user_id TEXT REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked_at TEXT,
  revoked_by_admin_user_id TEXT REFERENCES admin_users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_booking_restriction_overrides_lookup
  ON booking_restriction_overrides(identifier_type, identifier_normalized, expires_at, revoked_at);

CREATE TABLE IF NOT EXISTS booking_restriction_attempts (
  id TEXT PRIMARY KEY,
  restriction_id TEXT REFERENCES booking_restrictions(id) ON DELETE SET NULL,
  identifier_type TEXT NOT NULL CHECK (identifier_type IN ('email','phone','address','customer')),
  identifier_hash TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',
  reference TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_booking_restriction_attempts_created
  ON booking_restriction_attempts(created_at DESC);
-- Contact snapshot for each signing packet. This lets an unsigned packet be
-- invalidated when the transaction contact changes, without rewriting an
-- already signed document.
CREATE TABLE IF NOT EXISTS signing_request_contacts (
  signing_request_id TEXT PRIMARY KEY REFERENCES signing_requests(id) ON DELETE CASCADE,
  legal_name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
