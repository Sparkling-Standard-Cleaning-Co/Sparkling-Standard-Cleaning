-- Recurring service add-ons and occurrence-level collection controls.
-- Additive and history-preserving: prior plans, invoices, payments and
-- authorizations remain valid and unchanged.
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS recurring_plan_addons (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL REFERENCES recurring_plans(id) ON DELETE CASCADE,
  service_code TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity >= 1 AND quantity <= 20),
  unit_price_cents INTEGER NOT NULL DEFAULT 0 CHECK (unit_price_cents >= 0),
  duration_minutes INTEGER NOT NULL DEFAULT 0 CHECK (duration_minutes >= 0 AND duration_minutes <= 600),
  tax_treatment TEXT NOT NULL DEFAULT 'unresolved'
    CHECK (tax_treatment IN ('unresolved', 'taxable', 'exempt')),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  replaced_addon_id TEXT REFERENCES recurring_plan_addons(id) ON DELETE SET NULL,
  created_by_admin_user_id TEXT REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  removed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_recurring_plan_addons_plan
  ON recurring_plan_addons(plan_id, active, created_at);

ALTER TABLE payment_authorizations ADD COLUMN recurring_plan_id TEXT REFERENCES recurring_plans(id) ON DELETE SET NULL;
ALTER TABLE payment_authorizations ADD COLUMN first_charge_date TEXT;

CREATE INDEX IF NOT EXISTS idx_payment_authorizations_recurring_plan
  ON payment_authorizations(recurring_plan_id, status);

ALTER TABLE card_charge_requests ADD COLUMN service_occurrence_key TEXT NOT NULL DEFAULT '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_card_charge_requests_occurrence_active
  ON card_charge_requests(service_occurrence_key)
  WHERE service_occurrence_key <> ''
    AND status IN ('pending', 'processing', 'requires_action', 'succeeded', 'uncertain');

ALTER TABLE payments ADD COLUMN service_occurrence_key TEXT NOT NULL DEFAULT '';
ALTER TABLE payments ADD COLUMN service_date TEXT NOT NULL DEFAULT '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_occurrence_active
  ON payments(service_occurrence_key)
  WHERE service_occurrence_key <> ''
    AND status IN ('pending', 'succeeded', 'refunded', 'partially_refunded');

-- Immutable appointment/invoice snapshots for recurring visit scope and pricing.
-- Empty '{}' means the snapshot has not yet been captured; legacy rows remain valid.
ALTER TABLE appointments ADD COLUMN recurring_snapshot_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE invoices ADD COLUMN recurring_snapshot_json TEXT NOT NULL DEFAULT '{}';
