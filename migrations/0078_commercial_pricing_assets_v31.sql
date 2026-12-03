-- Commercial pricing, agreement and asset-library finalization (owner
-- authorized 2026-12-02). Additive only. Historical executed agreements,
-- invoices and immutable snapshots are never rewritten.
--
-- The structured pricing columns coexist with the historical manual
-- `discount_cents` field so existing proposals and contracts continue to
-- calculate exactly as before. New proposals store named discount rules,
-- agreement terms and per-invoice discount applications.

-- ---------------------------------------------------------------------------
-- Proposal agreement and discount metadata
-- ---------------------------------------------------------------------------
ALTER TABLE commercial_proposals ADD COLUMN agreement_term TEXT NOT NULL DEFAULT 'month_to_month';
ALTER TABLE commercial_proposals ADD COLUMN agreement_start_date TEXT;
ALTER TABLE commercial_proposals ADD COLUMN agreement_end_date TEXT;
ALTER TABLE commercial_proposals ADD COLUMN discount_rules_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE commercial_proposals ADD COLUMN price_match_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE commercial_proposals ADD COLUMN discount_rule_version TEXT NOT NULL DEFAULT '';
ALTER TABLE commercial_proposals ADD COLUMN first_cleaning_base_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE commercial_proposals ADD COLUMN first_invoice_discount_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE commercial_proposals ADD COLUMN recurring_discount_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE commercial_proposals ADD COLUMN ongoing_invoice_total_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE commercial_proposals ADD COLUMN internal_cost_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE commercial_proposals ADD COLUMN margin_snapshot_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE commercial_proposals ADD COLUMN discount_approved_by_admin_user_id TEXT
  REFERENCES admin_users(id) ON DELETE SET NULL;
ALTER TABLE commercial_proposals ADD COLUMN discount_approved_at TEXT;

CREATE INDEX IF NOT EXISTS idx_commercial_proposals_agreement_term
  ON commercial_proposals(agreement_term, status);

-- ---------------------------------------------------------------------------
-- Contract agreement and discount metadata
-- ---------------------------------------------------------------------------
ALTER TABLE commercial_contracts ADD COLUMN agreement_term TEXT NOT NULL DEFAULT 'month_to_month';
ALTER TABLE commercial_contracts ADD COLUMN agreement_start_date TEXT;
ALTER TABLE commercial_contracts ADD COLUMN agreement_end_date TEXT;
ALTER TABLE commercial_contracts ADD COLUMN discount_rules_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE commercial_contracts ADD COLUMN price_match_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE commercial_contracts ADD COLUMN discount_rule_version TEXT NOT NULL DEFAULT '';
ALTER TABLE commercial_contracts ADD COLUMN first_cleaning_base_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE commercial_contracts ADD COLUMN first_invoice_discount_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE commercial_contracts ADD COLUMN recurring_discount_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE commercial_contracts ADD COLUMN ongoing_invoice_total_cents INTEGER NOT NULL DEFAULT 0;
ALTER TABLE commercial_contracts ADD COLUMN first_cleaning_redeemed_at TEXT;
ALTER TABLE commercial_contracts ADD COLUMN discount_approved_by_admin_user_id TEXT
  REFERENCES admin_users(id) ON DELETE SET NULL;
ALTER TABLE commercial_contracts ADD COLUMN discount_approved_at TEXT;

CREATE INDEX IF NOT EXISTS idx_commercial_contracts_agreement_term
  ON commercial_contracts(agreement_term, status, agreement_end_date);

-- ---------------------------------------------------------------------------
-- Per-charge discount applications and first-cleaning redemption ledger
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS commercial_discount_applications (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  proposal_id TEXT REFERENCES commercial_proposals(id) ON DELETE SET NULL,
  contract_id TEXT REFERENCES commercial_contracts(id) ON DELETE SET NULL,
  invoice_id TEXT REFERENCES invoices(id) ON DELETE SET NULL,
  offer TEXT NOT NULL,
  rate_bps INTEGER NOT NULL DEFAULT 0,
  scope TEXT NOT NULL DEFAULT 'recurring_term',
  pool TEXT NOT NULL DEFAULT '',
  base_cents INTEGER NOT NULL DEFAULT 0,
  amount_cents INTEGER NOT NULL DEFAULT 0,
  service_period_start TEXT,
  service_period_end TEXT,
  eligibility_json TEXT NOT NULL DEFAULT '{}',
  rule_version TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'applied' CHECK (status IN ('applied','reversed')),
  exception_approved_by_admin_user_id TEXT REFERENCES admin_users(id) ON DELETE SET NULL,
  exception_reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_commercial_discount_applications_invoice
  ON commercial_discount_applications(invoice_id, offer);
CREATE INDEX IF NOT EXISTS idx_commercial_discount_applications_contract
  ON commercial_discount_applications(contract_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_commercial_discount_applications_customer
  ON commercial_discount_applications(customer_id, created_at DESC);

-- Ordinary first-cleaning redemption is once per new commercial customer.
-- An owner-documented exception is explicit, audited and does not rely on
-- bypassing this index.
CREATE UNIQUE INDEX IF NOT EXISTS idx_commercial_first_cleaning_once
  ON commercial_discount_applications(customer_id)
  WHERE offer = 'first_cleaning_10'
    AND scope = 'first_cleaning'
    AND status = 'applied'
    AND exception_approved_by_admin_user_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_commercial_discount_invoice_offer_pool
  ON commercial_discount_applications(invoice_id, offer, pool)
  WHERE invoice_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Competitive price-match review record
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS commercial_price_matches (
  id TEXT PRIMARY KEY,
  proposal_id TEXT NOT NULL REFERENCES commercial_proposals(id) ON DELETE CASCADE,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  competitor_name TEXT NOT NULL,
  competitor_proposal_date TEXT,
  scope_summary TEXT NOT NULL DEFAULT '',
  frequency TEXT NOT NULL DEFAULT '',
  quoted_amount_cents INTEGER NOT NULL DEFAULT 0,
  comparable_amount_cents INTEGER NOT NULL DEFAULT 0,
  approved_rate_bps INTEGER NOT NULL DEFAULT 0,
  approved_amount_cents INTEGER NOT NULL DEFAULT 0,
  supporting_notes TEXT NOT NULL DEFAULT '',
  confidential_documents_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','approved','rejected')),
  approved_by_admin_user_id TEXT REFERENCES admin_users(id) ON DELETE SET NULL,
  approved_at TEXT,
  created_by_admin_user_id TEXT REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_commercial_price_matches_proposal
  ON commercial_price_matches(proposal_id, status, created_at DESC);

-- ---------------------------------------------------------------------------
-- Authorized vendor credential delivery
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS commercial_vendor_document_deliveries (
  id TEXT PRIMARY KEY,
  customer_id TEXT REFERENCES customers(id) ON DELETE SET NULL,
  recipient_name TEXT NOT NULL DEFAULT '',
  recipient_email TEXT NOT NULL,
  recipient_organization TEXT NOT NULL DEFAULT '',
  purpose TEXT NOT NULL,
  asset_ids_json TEXT NOT NULL DEFAULT '[]',
  asset_snapshot_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'prepared'
    CHECK (status IN ('prepared','sent','failed','not_configured')),
  provider_status INTEGER,
  provider_id TEXT,
  error_code TEXT NOT NULL DEFAULT '',
  created_by_admin_user_id TEXT REFERENCES admin_users(id) ON DELETE SET NULL,
  sent_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_commercial_vendor_deliveries_customer
  ON commercial_vendor_document_deliveries(customer_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Immutable packet attachment snapshot
-- ---------------------------------------------------------------------------
ALTER TABLE commercial_packet_deliveries ADD COLUMN asset_snapshot_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE commercial_packet_deliveries ADD COLUMN packet_sha256 TEXT NOT NULL DEFAULT '';

-- ---------------------------------------------------------------------------
-- Sales asset families, version labels and lifecycle audit
-- ---------------------------------------------------------------------------
ALTER TABLE commercial_sales_assets ADD COLUMN family_key TEXT NOT NULL DEFAULT '';
ALTER TABLE commercial_sales_assets ADD COLUMN version_label TEXT NOT NULL DEFAULT '';
ALTER TABLE commercial_sales_assets ADD COLUMN replaces_asset_id TEXT
  REFERENCES commercial_sales_assets(id) ON DELETE SET NULL;
ALTER TABLE commercial_sales_assets ADD COLUMN archived_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE commercial_sales_assets ADD COLUMN restored_at TEXT;
ALTER TABLE commercial_sales_assets ADD COLUMN packet_role TEXT NOT NULL DEFAULT '';
ALTER TABLE commercial_sales_assets ADD COLUMN confidentiality TEXT NOT NULL DEFAULT '';

-- Conservative backfill: only give a kind its stable family key when it has a
-- single active document. Ambiguous historical groups remain separate and are
-- reported by scripts/commercial-asset-family-report.mjs before any manual
-- grouping decision.
UPDATE commercial_sales_assets
SET family_key = kind
WHERE family_key = ''
  AND status = 'active'
  AND (
    SELECT COUNT(*)
    FROM commercial_sales_assets AS candidate
    WHERE candidate.kind = commercial_sales_assets.kind
      AND candidate.status = 'active'
  ) = 1;

UPDATE commercial_sales_assets
SET family_key = kind || '-' || substr(id, -8)
WHERE family_key = '';

UPDATE commercial_sales_assets
SET version_label = 'Version 1'
WHERE version_label = '';

UPDATE commercial_sales_assets
SET confidentiality = CASE
    WHEN kind LIKE 'private_%' THEN 'confidential_vendor'
    WHEN kind IN ('walkthrough_form','inspection_form') THEN 'internal'
    ELSE 'customer_facing'
  END
WHERE confidentiality = '';

CREATE INDEX IF NOT EXISTS idx_commercial_sales_assets_family
  ON commercial_sales_assets(kind, family_key, status, created_at DESC);

-- One active document per logical family. The partial predicate deliberately
-- ignores legacy rows whose family key is empty.
CREATE UNIQUE INDEX IF NOT EXISTS idx_commercial_sales_assets_family_active
  ON commercial_sales_assets(kind, family_key)
  WHERE status = 'active' AND family_key <> '';
