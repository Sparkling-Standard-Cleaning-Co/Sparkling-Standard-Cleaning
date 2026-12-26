-- Proposed retention policies for owner and counsel review.
-- Every policy is seeded as draft with automatic cleanup disabled. Nothing is
-- deleted, archived or anonymized until the owner explicitly approves a policy.
PRAGMA foreign_keys = ON;

INSERT OR IGNORE INTO retention_policies
  (id, record_type, description, retention_months, automatic_cleanup, status)
VALUES
  ('rpol_prop_leads', 'leads',
   'Proposed: general inquiries retained 24 months after last activity unless a linked customer, agreement or financial record requires longer retention.',
   24, 0, 'draft'),
  ('rpol_prop_customer_notes', 'customer_notes',
   'Proposed: internal customer notes reviewed for retention 36 months after the last customer activity.',
   36, 0, 'draft'),
  ('rpol_prop_communications', 'communications',
   'Proposed: delivery and message records retained 24 months after the message date; financial receipts follow invoice retention.',
   24, 0, 'draft'),
  ('rpol_prop_job_media_photos', 'job_media_photos',
   'Proposed: job before/after photos retained 18 months after service unless needed for an open issue, claim or legal hold.',
   18, 0, 'draft'),
  ('rpol_prop_booking_holds', 'booking_holds',
   'Proposed: expired temporary booking holds eligible for cleanup 1 month after expiration. Confirmed appointments are excluded.',
   1, 0, 'draft'),
  ('rpol_prop_admin_sessions', 'admin_sessions',
   'Proposed: expired or revoked administrator sessions eligible for cleanup 1 month after expiration. Security audit rows follow audit retention.',
   1, 0, 'draft'),
  ('rpol_prop_portal_sessions', 'customer_portal_sessions',
   'Proposed: expired or revoked customer portal sessions eligible for cleanup 3 months after expiration or revocation.',
   3, 0, 'draft'),
  ('rpol_prop_admin_audit', 'admin_audit',
   'Proposed: administrator audit history retained 84 months (7 years) for security and financial accountability.',
   84, 0, 'draft'),
  ('rpol_prop_portal_audit', 'customer_portal_audit',
   'Proposed: customer portal security/activity audit retained 24 months after the event.',
   24, 0, 'draft'),
  ('rpol_prop_property_access_notes', 'property_access_notes',
   'Proposed: legacy free-text property access notes reviewed 30 days after the last completed or cancelled service and replaced by the access-method workflow.',
   1, 0, 'draft');
