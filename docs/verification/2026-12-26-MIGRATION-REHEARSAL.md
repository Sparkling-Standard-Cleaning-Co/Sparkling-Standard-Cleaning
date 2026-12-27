# Migration Rehearsal Evidence — 2026-12-26

**Scope:** isolated in-memory SQLite (D1-compatible SQL surface) rehearsal of every migration added after the production baseline.  
**Command:** `npm run migrations:rehearse`  
**Raw output:** `docs/verification/2026-12-26-migration-rehearsal-output.json`  
**Production D1:** untouched. No production migration, backup restore or live record mutation was performed.

## Sequence rehearsed

1. Applied production baseline migrations `0001`–`0081` (81 files).
2. Seeded populated synthetic business records using baseline-only columns:
   - customer, contact, property, lead, estimate, appointment, invoice, invoice line, payment, agreement
   - portal token/session, admin session, team member, appointment resource
   - nine legacy portal request rows covering every previously allowed kind (`question`, `reschedule`, `billing`, `service`, `documents`)
   - job media, checklist/item, customer consent and active legal hold
3. Applied every pending migration in order:
   - `0082_admin_tasks.sql`
   - `0083_inquiry_sales_pipeline.sql`
   - `0084_portal_request_kinds.sql` (portal request table rebuild by copy)
   - `0085_retention_policy_proposals.sql`
   - `0086_job_issue_reports.sql`
   - `0087_property_access_vault.sql`
   - `0088_first_party_analytics.sql`
   - `0089_portal_structured_requests.sql`
   - `0090_admin_security_events.sql`
   - `0091_employee_job_progress_media.sql`
4. Verified counts, row-content hashes, legacy-column equality, defaults, indexes, foreign keys and integrity.
5. Applied all 91 migrations to a second fresh empty database as a clean-install control.

## Result

**PASS — 39 of 39 checks passed.**

- Baseline + pending: 81 + 10 = **91 migrations**.
- Every seeded business table retained its exact row count.
- `customer_portal_requests` row hash and every legacy column value were unchanged across the `0084` rebuild and `0089` additive columns.
- Existing portal rows received `details_json = '{}'`, empty resolution fields and null resolution timestamps.
- Invoice and payment content hashes were unchanged.
- `job_media`, `admin_sessions` and `customer_portal_sessions` rows were preserved; new columns defaulted safely.
- `PRAGMA foreign_key_check` returned zero violations after every pending migration and after the full sequence.
- `PRAGMA integrity_check` returned `ok`.
- Temporary table `customer_portal_requests_new` was removed by `0084`.
- Both portal request indexes exist (`idx_portal_requests_customer`, `idx_portal_requests_status`).
- New request kinds `cancellation` and `profile` are accepted.
- Previous-application insert shapes still succeed for portal requests and admin sessions (new columns default).
- Ten retention policies were seeded as `draft` with `automatic_cleanup = 0`.
- Clean empty-database install of all 91 migrations succeeded with zero foreign-key issues.

## Why the deployment sequence changed

The prior proposed sequence assumed additive migrations only. Migration `0084` performs a copy-rebuild of `customer_portal_requests` (`CREATE new → INSERT SELECT every row → DROP old → RENAME`). The rehearsal proves that rebuild preserves every existing row, then `0089` adds structured-request columns without rebuilding or deleting data.

## Deployment safety requirements

Before any production migration:

1. Confirm production baseline through authorized read-only checks (`main` source, current deployment, migration count 81).
2. Take a fresh encrypted D1 export/backup; record archive identity/hash and verify it is independently recoverable.
3. Apply `0082`–`0091` in numeric order to production D1.
4. Verify `SELECT COUNT(*) FROM migrations` = 91 (or the deployment's migration registry equivalent), `PRAGMA foreign_key_check` empty, `PRAGMA integrity_check` ok, and preserved record counts for portal requests, appointments, invoices, payments, signatures and customers.
5. Deploy the application through the normal Cloudflare Pages pipeline only after explicit owner approval.
6. If rollback is required, do **not** run ad-hoc reverse SQL that could drop post-deployment business rows. Roll back the application to the prior deployment; if schema rollback is absolutely required, restore the pre-deployment backup into an isolated environment, export post-deployment deltas (new records) and reconcile them before replacing production. Never blind-restore over newer payments, signatures, invoices or customer activity.
