-- Document packet reconciliation (owner authorized 2026-12-02).
--
-- The production library contained five legacy "starter" shells that were
-- active but empty. They were never authoritative service packets and made the
-- owner dashboard report false "packets needing documents" warnings.
--
-- STR and employee onboarding are active operational workflows whose completed
-- approved packets were saved as inactive. Activate the existing approved
-- packages instead of creating duplicate packets. Specialty/add-on work also
-- has a complete approved packet and a supported service path.
--
-- Nothing is deleted: every retired starter remains available for audit.

UPDATE document_bundles
SET status = 'inactive',
    archived_at = COALESCE(archived_at, CURRENT_TIMESTAMP),
    updated_at = CURRENT_TIMESTAMP
WHERE code IN (
    'packet.first_time_customer',
    'packet.move_in_out',
    'packet.recurring_residential',
    'packet.residential_one_time',
    'packet.employee_onboarding'
  )
  AND is_system = 1
  AND NOT EXISTS (
    SELECT 1 FROM document_bundle_items i WHERE i.bundle_id = document_bundles.id
  );

UPDATE document_bundles
SET status = 'active',
    archived_at = NULL,
    updated_at = CURRENT_TIMESTAMP
WHERE code IN ('customer.str', 'employee.onboarding', 'customer.specialty_addons')
  AND EXISTS (
    SELECT 1
    FROM document_bundle_items i
    JOIN document_templates t ON t.id = i.template_id
    WHERE i.bundle_id = document_bundles.id AND t.status = 'approved'
  );
