# Final billing release runbook — migrations 0078 and 0079

Status: **prepared only; not applied or deployed. Owner approval is required.**

Branch: `production-safe`  
Preserved commits: `797355a`, `2398a08`, `bdb132f`, plus the final acceptance fix commit containing this runbook and the snapshot/tax/trigger controls described in `docs/verification/2026-12-19-FINAL-BILLING-ACCEPTANCE.md`.

## 1. Verified baseline (read-only, 2026-12-20 UTC)

- Production branch `main` / application commit: `de6c20ada43987515359d286da2d0416d29b20ce`.
- Production Pages deployment: `2910c094-a05d-4f84-abab-f9101b740d2b` (`main`, source `de6c20a`).
- Preview Pages deployment on `production-safe`: `03104fab-73d3-47d1-aaf6-e69241c60db7` (source `de6c20a`).
- Production D1 (`sparkling-standard-operations`, `82af5623-e4a0-48c5-b5da-b3aea5e84105`): **77 migrations**, 138 tables, **0 foreign-key violations**.
- Production record baseline: 19 customers, 21 properties, 22 appointments, 3 recurring plans, 4 invoices, 3 payments, 0 `payment_authorizations`, 0 `saved_payment_methods`.
- Pre-release D1 SQL export created outside the repository and independently restored in memory by `scripts/backup/verify-d1-export.mjs`: **4,542,546 bytes**, SHA-256 `74ed6f1ecd3a492c7de3f0e9a3e49c59862093da5d17f85a239306ea557cf425`, 77 migrations, 137 restorable tables, 0 foreign-key violations. Customer/property/appointment/invoice/lead/application/signing counts matched production. The plaintext export is temporary operating data; it is not committed, and an encrypted backup must be produced through the approved backup control path before release.
- Feature gates: the production Pages secret list contains no `ADMIN_STRIPE_*` entries, and this release changes no secrets or variables. Confirm project text variables in the Cloudflare dashboard before release; code treats `ADMIN_STRIPE_SAVED_CARDS_ENABLED`, `ADMIN_STRIPE_OFF_SESSION_ENABLED` and `ADMIN_STRIPE_AUTOMATIC_COLLECTION_ENABLED` as disabled unless explicitly set to `true`.
- Normal recurring Worker run history remained at `2026-12-19` failed (plans 2, synced 0, errors 2); the next scheduled run is `2026-12-20T09:00:00Z` and had not occurred at baseline inspection. No manual Worker trigger was used.

## 2. Required migration order and compatibility

Apply in this exact order, before deploying code that reads the new objects:

1. `migrations/0078_customer_automatic_payments_and_geocode_backoff.sql`
2. `migrations/0079_recurring_plan_addons_and_collection_controls.sql`

Both are additive and idempotent-safe for existing rows:

- `0078` adds customer payment preferences, saved-method metadata/default uniqueness, structured authorization fields, payment-method enrollment and card-charge request tables, and bounded geocoding retry fields.
- `0079` adds history-preserving recurring add-ons, recurring-plan/first-charge authorization fields, occurrence identity/date fields, immutable `appointments.recurring_snapshot_json` and `invoices.recurring_snapshot_json`, and partial unique occurrence indexes. Legacy rows default safely (`one_time`, `after_service`, empty occurrence key/snapshot, null plan/first-charge).
- No destructive backfill, deletion, invoice rewrite or signed-document rewrite occurs.

Simulation result: applied migrations through `0077`, seeded existing plan, authorization, invoice and payment rows, then applied `0078` and `0079`; **79 migrations applied**, existing rows preserved, new columns/tables/indexes present, **0 foreign-key violations**.

## 3. Owner release approval and backup gate

Do not proceed until the owner explicitly approves the release. Before applying anything to production:

1. Create and verify an encrypted complete backup through Admin -> Data & Storage (or the approved `backup.yml` / backup control workflow). Confirm restore test and record archive/hash.
2. Confirm the release candidate is the commit containing this runbook, with `797355a`, `2398a08` and `bdb132f` in its ancestry.
3. Confirm no live payment gate is being changed as part of deployment.
4. Keep the plaintext D1 export private; do not commit or package it.

## 4. Apply migrations (after approval)

Use the existing protected `.github/workflows/d1-migrate.yml` with `confirmation=APPLY` (or the equivalent owner-approved operator procedure), which:

1. resolves the production D1 database id;
2. lists pending migrations;
3. applies pending migrations in filename order (`0078`, then `0079`);
4. verifies migration/table counts;
5. runs `PRAGMA foreign_key_check`.

Expected result after apply: **79 migrations**, 0 foreign-key violations, existing financial/customer records unchanged. Do not re-run blindly if a partial migration is reported; inspect `d1_migrations` and apply only the missing file.

## 5. Deploy application code (after migrations pass)

Deploy the approved application commit through the normal Cloudflare Pages production path (`main` push or owner-approved equivalent). This deployment is code only; it must not add or enable `ADMIN_STRIPE_*` secrets or variables.

Post-deploy verification:

- `/` and `/admin/` return expected status and admin remains `noindex`.
- Unauthenticated admin payment endpoints return 401/403.
- Production D1 remains 79 migrations and 0 foreign-key violations.
- Existing customers, recurring plans, invoices, payments and paid Deep Cleaning invoice/tip remain intact.
- Check the next normal scheduled Worker run after deployment; do not manually trigger it for testing.
- Do not create live charges, test charges, customer messages or new authorization/card records without separate owner authorization.

## 6. Rollback and recovery

- Before migrations: abort; no production change.
- Migration fails/partial: stop; inspect `d1_migrations`; apply only verified missing additive migration after fresh export; do not drop or rewrite financial history.
- Migrations succeed but application deploy fails: roll back the Pages deployment to prior production deployment `2910c094-a05d-4f84-abab-f9101b740d2b`; additive schema remains backward-compatible with old code.
- Data recovery: restore the verified pre-release D1 export only after exporting/checking any newer successful payments or customer records, or use D1 time-travel/forward repair without deleting payment, authorization, invoice or audit evidence.
- Keep automatic collection gate disabled until separate owner approval and customer readiness verification.

## 7. CI limitation

The repository's last GitHub `validate` workflow runs on `de6c20a` (`50529734551`, `50529760257`) failed in the browser job at the known flaky `tests/browser/admin-usability-corrections.test.mjs` wait; this is a pre-existing browser wait failure. Local validation, unit tests and focused browser tests were run for this candidate. The full browser suite and a new pushed CI run were not triggered because this work is unpushed and not deployed.
