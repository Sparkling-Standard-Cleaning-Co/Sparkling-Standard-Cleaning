# Proposed Retention Policies — Owner Review Required

Migration `0085_retention_policy_proposals.sql` adds ten **draft** retention
policies to the existing Retention Registry (`Admin -> Settings -> Data & Storage`).
Every proposal has `automatic_cleanup = 0` and `status = draft`.

**Nothing is deleted, archived or anonymized automatically.** The owner and
counsel must review the periods and explicitly approve each policy through the
Retention Registry before any cleanup is enabled. Legal holds continue to
override every retention action.

| Record type | Proposed retention | Notes |
| --- | --- | --- |
| `leads` | 24 months after last activity | Linked customers, agreements and financial records may require longer retention. |
| `customer_notes` | 36 months after last customer activity | Internal notes only; protected records and legal holds excluded. |
| `communications` | 24 months after message date | Receipts and invoice delivery follow financial record retention. |
| `job_media_photos` | 18 months after service | Preserve photos attached to open issues, claims or holds. |
| `booking_holds` | 1 month after expiration | Confirmed appointments are never included. |
| `admin_sessions` | 1 month after expiration/revocation | Audit rows follow audit retention. |
| `customer_portal_sessions` | 3 months after expiration/revocation | Security audit rows follow portal audit retention. |
| `admin_audit` | 84 months (7 years) | Security and financial accountability history. |
| `customer_portal_audit` | 24 months after event | Portal security/activity history. |
| `property_access_notes` | Review 30 days after last service | Legacy free-text access notes should move toward the separated access-method workflow. |

## Consent registry

- Every lead/estimate submission that passes server-verified Terms/Privacy
  acceptance now inserts a `customer_consents` row (`terms_of_service_and_privacy`,
  terms version, acceptance time) linked to the persisted customer.
- Portal marketing preference changes insert searchable consent rows
  (`marketing_email_opt_in` / `marketing_email_opt_out`) with the portal
  preference version and hashed IP.

## Activation boundary

Activating a policy or running an irreversible purge remains an explicit owner
action. The existing `photo_cleanup` action is preview-first and respects legal
holds. No production rows were deleted or altered by these proposals.
