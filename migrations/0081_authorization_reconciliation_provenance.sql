-- Reconciliation provenance for existing executed payment authorizations and
-- existing Stripe customer payment methods. Additive only; no historical
-- signature, document, payment or preference is rewritten or backfilled.
PRAGMA foreign_keys = ON;

ALTER TABLE payment_authorizations ADD COLUMN source_signing_request_id TEXT REFERENCES signing_requests(id) ON DELETE SET NULL;
ALTER TABLE payment_authorizations ADD COLUMN source_signature_id TEXT REFERENCES document_signatures(id) ON DELETE SET NULL;
ALTER TABLE payment_authorizations ADD COLUMN source_document_sha256 TEXT NOT NULL DEFAULT '';
ALTER TABLE payment_authorizations ADD COLUMN reconciled_by_admin_user_id TEXT REFERENCES admin_users(id) ON DELETE SET NULL;
ALTER TABLE payment_authorizations ADD COLUMN reconciled_at TEXT;
ALTER TABLE payment_authorizations ADD COLUMN reconciliation_evidence_json TEXT NOT NULL DEFAULT '{}';

CREATE INDEX IF NOT EXISTS idx_payment_authorizations_source_signature
  ON payment_authorizations(source_signature_id);

CREATE INDEX IF NOT EXISTS idx_payment_authorizations_source_request
  ON payment_authorizations(source_signing_request_id);

ALTER TABLE saved_payment_methods ADD COLUMN source TEXT NOT NULL DEFAULT 'hosted_setup';
ALTER TABLE saved_payment_methods ADD COLUMN reconciled_by_admin_user_id TEXT REFERENCES admin_users(id) ON DELETE SET NULL;
ALTER TABLE saved_payment_methods ADD COLUMN reconciled_at TEXT;
ALTER TABLE saved_payment_methods ADD COLUMN reconciliation_evidence_json TEXT NOT NULL DEFAULT '{}';
