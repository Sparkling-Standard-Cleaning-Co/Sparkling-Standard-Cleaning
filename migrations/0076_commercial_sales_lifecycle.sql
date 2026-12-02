-- Commercial sales lifecycle: authoritative packet activation, dedicated
-- commercial identity fields, invoice arrangements, private sales assets and
-- packet-delivery history.
ALTER TABLE commercial_proposals ADD COLUMN service_type TEXT NOT NULL DEFAULT 'commercial';
ALTER TABLE commercial_proposals ADD COLUMN legal_business_name TEXT NOT NULL DEFAULT '';
ALTER TABLE commercial_proposals ADD COLUMN signer_name TEXT NOT NULL DEFAULT '';
ALTER TABLE commercial_proposals ADD COLUMN signer_title TEXT NOT NULL DEFAULT '';
ALTER TABLE commercial_proposals ADD COLUMN billing_contact_name TEXT NOT NULL DEFAULT '';
ALTER TABLE commercial_proposals ADD COLUMN billing_contact_email TEXT NOT NULL DEFAULT '';
ALTER TABLE commercial_proposals ADD COLUMN responsible_payer TEXT NOT NULL DEFAULT '';
ALTER TABLE commercial_proposals ADD COLUMN facility_contact_name TEXT NOT NULL DEFAULT '';
ALTER TABLE commercial_proposals ADD COLUMN facility_contact_email TEXT NOT NULL DEFAULT '';
ALTER TABLE commercial_proposals ADD COLUMN facility_contact_phone TEXT NOT NULL DEFAULT '';
ALTER TABLE commercial_proposals ADD COLUMN payment_arrangement TEXT NOT NULL DEFAULT 'pay_now';
ALTER TABLE commercial_proposals ADD COLUMN access_custody INTEGER NOT NULL DEFAULT 0;
ALTER TABLE commercial_proposals ADD COLUMN invoice_arrangement_status TEXT NOT NULL DEFAULT 'not_requested';
ALTER TABLE commercial_proposals ADD COLUMN invoice_arrangement_approved_at TEXT;
ALTER TABLE commercial_proposals ADD COLUMN invoice_arrangement_approved_by_admin_user_id TEXT REFERENCES admin_users(id) ON DELETE SET NULL;
ALTER TABLE property_contacts ADD COLUMN title TEXT NOT NULL DEFAULT '';
ALTER TABLE signing_request_contacts ADD COLUMN title TEXT NOT NULL DEFAULT '';
ALTER TABLE commercial_contracts ADD COLUMN invoice_arrangement_status TEXT NOT NULL DEFAULT 'not_requested';
ALTER TABLE commercial_contracts ADD COLUMN invoice_arrangement_approved_at TEXT;

CREATE TABLE IF NOT EXISTS commercial_sales_assets (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  r2_key TEXT NOT NULL UNIQUE,
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL DEFAULT 'application/pdf',
  size_bytes INTEGER NOT NULL DEFAULT 0,
  sha256 TEXT NOT NULL DEFAULT '',
  visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('marketing','private')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  effective_date TEXT,
  expiration_date TEXT,
  verified_at TEXT,
  verified_by_admin_user_id TEXT REFERENCES admin_users(id) ON DELETE SET NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_commercial_sales_assets_kind
  ON commercial_sales_assets(kind, visibility, status);
CREATE INDEX IF NOT EXISTS idx_commercial_sales_assets_expiry
  ON commercial_sales_assets(expiration_date, status);

CREATE TABLE IF NOT EXISTS commercial_packet_deliveries (
  id TEXT PRIMARY KEY,
  customer_id TEXT REFERENCES customers(id) ON DELETE SET NULL,
  proposal_id TEXT REFERENCES commercial_proposals(id) ON DELETE SET NULL,
  packet_kind TEXT NOT NULL,
  asset_ids_json TEXT NOT NULL DEFAULT '[]',
  recipient_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  introduction TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'prepared'
    CHECK (status IN ('prepared','sent','failed','not_configured')),
  provider_status INTEGER,
  provider_id TEXT,
  error_code TEXT NOT NULL DEFAULT '',
  created_by_admin_user_id TEXT REFERENCES admin_users(id) ON DELETE SET NULL,
  sent_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_commercial_packet_deliveries_customer
  ON commercial_packet_deliveries(customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_commercial_packet_deliveries_proposal
  ON commercial_packet_deliveries(proposal_id, created_at DESC);

CREATE TABLE IF NOT EXISTS commercial_qualification_settings (
  id TEXT PRIMARY KEY CHECK (id = 'default'),
  gl_per_occurrence_cents INTEGER NOT NULL DEFAULT 100000000,
  gl_aggregate_cents INTEGER NOT NULL DEFAULT 200000000,
  workers_comp_active INTEGER NOT NULL DEFAULT 1 CHECK (workers_comp_active IN (0,1)),
  bond_active INTEGER NOT NULL DEFAULT 0 CHECK (bond_active IN (0,1)),
  bond_amount_cents INTEGER,
  bond_effective_date TEXT,
  bond_expiration_date TEXT,
  verified_at TEXT,
  verified_by_admin_user_id TEXT REFERENCES admin_users(id) ON DELETE SET NULL,
  public_claim_enabled INTEGER NOT NULL DEFAULT 1 CHECK (public_claim_enabled IN (0,1)),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT OR IGNORE INTO commercial_qualification_settings (id) VALUES ('default');

-- Activate the approved commercial/church/property packets. The empty legacy
-- packet.commercial_client shell is archived so it cannot be mistaken for a
-- real onboarding packet.
UPDATE document_bundles
SET status = 'active', archived_at = NULL, updated_at = CURRENT_TIMESTAMP
WHERE code IN ('customer.commercial','customer.church','customer.property_management');

UPDATE document_bundles
SET status = 'inactive', archived_at = COALESCE(archived_at, CURRENT_TIMESTAMP), updated_at = CURRENT_TIMESTAMP
WHERE code = 'packet.commercial_client'
  AND NOT EXISTS (SELECT 1 FROM document_bundle_items i WHERE i.bundle_id = document_bundles.id);

-- Key custody is required only when the signed access arrangement involves
-- retained keys, fobs, badges or access cards.
UPDATE document_bundle_items
SET required = 1,
    enforcement_stage = 'before_payment',
    condition_key = 'access_authorization',
    condition_value = 'yes'
WHERE template_id = 'doc_14d41a20-620c-4379-ac1a-1636cb078d27'
  AND bundle_id IN (
    SELECT id FROM document_bundles
    WHERE code IN ('customer.commercial','customer.church','customer.property_management')
  );

-- Never send the inactive saved-payment authorization with a property packet.
DELETE FROM document_bundle_items
WHERE bundle_id = (SELECT id FROM document_bundles WHERE code = 'customer.property_management')
  AND template_id = 'doc_18af2c3d-02bf-4c26-b9d3-c309c437c6b4';
