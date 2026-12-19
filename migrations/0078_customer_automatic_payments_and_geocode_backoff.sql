-- Customer billing control, multiple saved payment methods, structured
-- authorization scope and idempotent card-charge attempts. All changes are
-- additive and preserve existing payment, invoice and customer history.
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

-- Saved payment methods may now be multiple per customer. Only one active
-- default is permitted; revoked/expired rows remain for historical evidence.
ALTER TABLE saved_payment_methods ADD COLUMN billing_name TEXT NOT NULL DEFAULT '';
ALTER TABLE saved_payment_methods ADD COLUMN updated_at TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_saved_payment_methods_one_default
  ON saved_payment_methods(customer_id)
  WHERE is_default = 1 AND status = 'active';

-- Structured authorization scope. Existing rows default to single-use
-- after-service authorizations to preserve prior behavior.
ALTER TABLE payment_authorizations ADD COLUMN authorization_kind TEXT NOT NULL DEFAULT 'one_time'
  CHECK (authorization_kind IN ('one_time', 'recurring'));
ALTER TABLE payment_authorizations ADD COLUMN frequency TEXT;
ALTER TABLE payment_authorizations ADD COLUMN collection_timing TEXT NOT NULL DEFAULT 'after_service'
  CHECK (collection_timing IN ('before_service', 'after_service', 'on_billing_date'));
ALTER TABLE payment_authorizations ADD COLUMN expires_at TEXT;
ALTER TABLE payment_authorizations ADD COLUMN revoked_at TEXT;
ALTER TABLE payment_authorizations ADD COLUMN revoked_by_admin_user_id TEXT REFERENCES admin_users(id) ON DELETE SET NULL;

-- Hosted card enrollment attempts. Enrollment establishes a saved payment
-- method (storage consent) and does not authorize a charge by itself.
CREATE TABLE IF NOT EXISTS payment_method_enrollments (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  stripe_customer_id TEXT NOT NULL DEFAULT '',
  stripe_checkout_session_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','completed','expired','failed')),
  authorization_id TEXT REFERENCES payment_authorizations(id) ON DELETE SET NULL,
  saved_payment_method_id TEXT REFERENCES saved_payment_methods(id) ON DELETE SET NULL,
  created_by_admin_user_id TEXT REFERENCES admin_users(id) ON DELETE SET NULL,
  completed_at TEXT,
  error_detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_method_enrollments_session
  ON payment_method_enrollments(stripe_checkout_session_id)
  WHERE stripe_checkout_session_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_payment_method_enrollments_customer
  ON payment_method_enrollments(customer_id, created_at);

-- Idempotent manual card-charge requests. A replayed request returns its
-- recorded outcome instead of creating another invoice or provider charge.
CREATE TABLE IF NOT EXISTS card_charge_requests (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  branch_id TEXT REFERENCES branches(id) ON DELETE SET NULL,
  mode TEXT NOT NULL CHECK (mode IN ('invoice', 'new_charge')),
  initiator TEXT NOT NULL DEFAULT 'manual' CHECK (initiator IN ('manual', 'automatic')),
  invoice_id TEXT REFERENCES invoices(id) ON DELETE SET NULL,
  authorization_id TEXT REFERENCES payment_authorizations(id) ON DELETE SET NULL,
  saved_payment_method_id TEXT REFERENCES saved_payment_methods(id) ON DELETE SET NULL,
  amount_cents INTEGER NOT NULL DEFAULT 0,
  service_code TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  property_id TEXT REFERENCES properties(id) ON DELETE SET NULL,
  appointment_id TEXT REFERENCES appointments(id) ON DELETE SET NULL,
  service_date TEXT NOT NULL DEFAULT '',
  tax_cents INTEGER NOT NULL DEFAULT 0,
  tax_label TEXT NOT NULL DEFAULT '',
  payment_id TEXT REFERENCES payments(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','processing','requires_action','succeeded','declined','failed','uncertain','cancelled')),
  error_code TEXT NOT NULL DEFAULT '',
  provider_status TEXT NOT NULL DEFAULT '',
  created_by_admin_user_id TEXT REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_card_charge_requests_customer
  ON card_charge_requests(customer_id, created_at);

CREATE INDEX IF NOT EXISTS idx_card_charge_requests_invoice
  ON card_charge_requests(invoice_id);

-- Bounded geocoding recovery fields for recurring scheduling.
ALTER TABLE properties ADD COLUMN geocode_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE properties ADD COLUMN geocode_last_attempt_at TEXT;
ALTER TABLE properties ADD COLUMN geocode_next_attempt_at TEXT;
ALTER TABLE properties ADD COLUMN geocode_last_error TEXT NOT NULL DEFAULT '';
