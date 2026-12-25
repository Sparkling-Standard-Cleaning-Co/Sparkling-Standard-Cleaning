# 2026-12-25 release A stabilization containment

## Scope completed

This is an incremental stabilization slice toward Release A of the enterprise modernization directive. It is not the complete Release A-F implementation and is not deployed.

- Removed free-text access-code collection from the public facility estimator. Replaced it with a non-sensitive `access_preference` select and a clear instruction not to enter door, gate, alarm or lockbox codes.
- Added a server-side public-lead policy (`src/lib/forms/public-lead-policy.ts`) so legacy/cached clients cannot submit `access_notes`, `access_instructions`, `gate_code`, `alarm_code`, `door_code`, `lockbox_code` or `lockbox_combination`; the lead handler drops these before storage/notification.
- Lead notification no longer echoes sensitive access fields and labels non-sensitive access preference in readable language.
- Restricted property access/parking instructions to the owner in the customer/property API and admin editor. Other roles receive empty values from `getCustomer`, do not see the edit fields, cannot insert them on a new property, and preserve existing values on property updates.
- Removed property access/parking columns from the admin manual-booking property context response.
- Fixed the Customer File **Close** button: it now closes the customer detail and clears selection instead of opening the New Customer form.
- Removed the Gift Certificates view's dead link to the retired `/gift-admin/` authentication page.
- Updated `docs/operations/PROPERTY-ACCESS-SECURITY.md` to reflect the new containment state and the still-required encrypted vault/audited reveal.

## Evidence

- Commit: `f06854c` — `Contain access-data capture and fix admin navigation defects` (local `production-safe`; not pushed).
- Unit suite: **1,356 tests; 1,355 pass; 1 pre-existing skip; 0 fail**.
- `npm run verify`: `astro check` 0 errors; build 45 pages; validation passed 2,716 links.
- Full browser suite: **305/305 pass** (Chromium against the built site).
- No migration, production code deployment, live charge, email, customer record, schedule, pricing, document, or signature mutation occurred for this slice.

## Not complete / remaining Release A work

- Encrypted property-access credential vault, audited reveal, expiration/retention cleanup and historical access-instruction remediation/derivative review are not implemented.
- Dependency remediation (Astro/Vite critical/high advisories), GitHub branch protection/secret-history review, CSP/cookie/origin hardening and provider callback re-verification are not complete.
- Recovery-key escrow and clean-machine restore rehearsal are not complete.
- Recurring worker post-repair scheduled run was not artificially triggered; production scheduling should be observed on the next normal worker run and alert resolution verified only when the underlying condition is confirmed fixed.
- No production deployment was made; the live deployment remains `2f2e495b-d34f-4985-b63b-6e97911e0de6` from `5156a97`.
