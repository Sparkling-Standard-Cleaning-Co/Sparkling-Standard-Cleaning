-- Commercial sales-tax jurisdiction, exemption and snapshot support.
-- Additive only. Historical proposals, contracts and invoices keep their
-- stored amounts. New proposals record the verified service jurisdiction,
-- taxable/non-taxable base, exemption basis and any owner override.

-- ---------------------------------------------------------------------------
-- Verified property county (service-location tax identity)
-- ---------------------------------------------------------------------------
ALTER TABLE properties ADD COLUMN county TEXT NOT NULL DEFAULT '';
ALTER TABLE properties ADD COLUMN county_source TEXT NOT NULL DEFAULT '';
ALTER TABLE properties ADD COLUMN county_verified_at TEXT;

-- ---------------------------------------------------------------------------
-- Private exemption certificate register
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS commercial_tax_exemptions (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  certificate_number TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('verified','pending','expired','missing','revoked')),
  effective_date TEXT,
  expiration_date TEXT,
  document_reference TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  verified_by_admin_user_id TEXT REFERENCES admin_users(id) ON DELETE SET NULL,
  verified_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_commercial_tax_exemptions_customer
  ON commercial_tax_exemptions(customer_id, status, expiration_date);

-- ---------------------------------------------------------------------------
-- Proposal tax snapshot
-- ---------------------------------------------------------------------------
ALTER TABLE commercial_proposals ADD COLUMN tax_treatment TEXT NOT NULL DEFAULT '';
ALTER TABLE commercial_proposals ADD COLUMN tax_jurisdiction_key TEXT NOT NULL DEFAULT '';
ALTER TABLE commercial_proposals ADD COLUMN tax_jurisdiction_label TEXT NOT NULL DEFAULT '';
ALTER TABLE commercial_proposals ADD COLUMN tax_state TEXT NOT NULL DEFAULT '';
ALTER TABLE commercial_proposals ADD COLUMN tax_county TEXT NOT NULL DEFAULT '';
ALTER TABLE commercial_proposals ADD COLUMN tax_base_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE commercial_proposals ADD COLUMN tax_nontaxable_base_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE commercial_proposals ADD COLUMN tax_exemption_id TEXT
  REFERENCES commercial_tax_exemptions(id) ON DELETE SET NULL;
ALTER TABLE commercial_proposals ADD COLUMN tax_exemption_basis TEXT NOT NULL DEFAULT '';
ALTER TABLE commercial_proposals ADD COLUMN tax_override_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE commercial_proposals ADD COLUMN tax_snapshot_json TEXT NOT NULL DEFAULT '{}';

CREATE INDEX IF NOT EXISTS idx_commercial_proposals_tax_treatment
  ON commercial_proposals(tax_treatment, status);

-- ---------------------------------------------------------------------------
-- Contract tax snapshot
-- ---------------------------------------------------------------------------
ALTER TABLE commercial_contracts ADD COLUMN tax_treatment TEXT NOT NULL DEFAULT '';
ALTER TABLE commercial_contracts ADD COLUMN tax_jurisdiction_key TEXT NOT NULL DEFAULT '';
ALTER TABLE commercial_contracts ADD COLUMN tax_jurisdiction_label TEXT NOT NULL DEFAULT '';
ALTER TABLE commercial_contracts ADD COLUMN tax_state TEXT NOT NULL DEFAULT '';
ALTER TABLE commercial_contracts ADD COLUMN tax_county TEXT NOT NULL DEFAULT '';
ALTER TABLE commercial_contracts ADD COLUMN tax_base_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE commercial_contracts ADD COLUMN tax_nontaxable_base_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE commercial_contracts ADD COLUMN tax_exemption_id TEXT
  REFERENCES commercial_tax_exemptions(id) ON DELETE SET NULL;
ALTER TABLE commercial_contracts ADD COLUMN tax_exemption_basis TEXT NOT NULL DEFAULT '';
ALTER TABLE commercial_contracts ADD COLUMN tax_override_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE commercial_contracts ADD COLUMN tax_snapshot_json TEXT NOT NULL DEFAULT '{}';
