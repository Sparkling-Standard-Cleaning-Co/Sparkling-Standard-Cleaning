# Final billing release acceptance and operational readiness

Date: 2026-12-19 local (2026-12-20 UTC inspection)
Branch: `production-safe`
Accepted baseline local HEAD at start: `bdb132f` (`797355a`, `2398a08`, `bdb132f` preserved)
Candidate: this final targeted fix commit on top of `bdb132f`
Production application baseline: `de6c20ada43987515359d286da2d0416d29b20ce` (`main`)
Production D1: **77 applied migrations** (migrations `0078` and `0079` remain local/unapplied)

This record is redacted: no customer name, address, contact detail, invoice/payment identifier or
provider credential is reproduced. The private owner recovery preview remains outside the
repository.

## 1. Final financial integrity verification

Implemented and locally verified:

- **Immutable appointment snapshots:** `appointments.recurring_snapshot_json` captures captured
  timestamp, plan/service/frequency, base price and duration, and each active add-on's id, code,
  description/name, quantity, unit price, total, per-item/total duration and tax treatment
  (`unresolved`, `taxable` or `exempt`). Snapshots are captured when a recurring visit is scheduled
  or before legacy appointment data can be changed.
- **Immutable invoice snapshots:** finalized recurring-visit invoices copy the appointment snapshot
  into `invoices.recurring_snapshot_json`, write a non-calculating tax payload to
  `invoices.tax_snapshot_json`, and itemize base cleaning plus each add-on as separate invoice
  lines. Existing invoices are never rewritten.
- **Prospective-only add-on/price changes:** replacing/removing add-ons and changing plan base
  price after a visit snapshot exists leaves the completed visit's price, descriptions, durations
  and scope unchanged. A test changes the plan price and add-ons after snapshot capture and confirms
  the later invoice still uses the frozen snapshot and exact line amounts.
- **Unresolved tax is actionable:** an unresolved add-on tax treatment blocks completed-visit
  invoice creation (`recurring_addon_tax_unresolved`) and blocks manual/automatic collection before
  the provider. Admin -> Recurring Plans lists the affected visits and lets the owner set
  `Taxable` or `Exempt`; the action updates only tax metadata (never price, quantity, description
  or duration), then invoice creation/collection can proceed. No tax amount is guessed.
- **Confirmed appointments are preserved:** routine sync (including the daily Worker) and add-on
  changes never silently reschedule, extend, overbook or modify an existing confirmed appointment's
  time, duration, notes, calendar event or billing snapshot. New/unscheduled occurrences use the
  updated add-on duration/configuration. Explicit future-series schedule changes retain their
  validated apply path and rollback.
- **Automatic collection lifecycle:** the smallest reliable connection is implemented as
  `attemptAutomaticInvoiceCollection`, called only after a newly finalized itemized recurring-visit
  invoice is created. It requires the new explicit `ADMIN_STRIPE_AUTOMATIC_COLLECTION_ENABLED=true`
  gate plus the existing saved-card/off-session gates, automatic preference ON, active verified
  recurring authorization linked to the plan, active saved card, completed occurrence, finalized
  open invoice and resolved snapshot tax. It uses the existing idempotent occurrence/request
  identities and delivers an idempotent receipt on synchronous success; the Stripe webhook also
  delivers/reuses an idempotent receipt for duplicate succeeded events. It never triggers from
  schedule generation or previously existing invoices and never creates a Stripe subscription.
  **Production automatic collection remains disabled** until explicit owner approval and
  customer-specific readiness.

## 2. Local verification

- Full unit suite: **1,342 tests — 1,341 passed, 1 pre-existing skip, 0 failed**.
- Focused recurring/collection files: **65/65 passed**
  (`recurring-addons`, `recurring-integrity`, `recurring-lifecycle`, `automatic-payments`,
  `card-charges`), including new snapshot, tax-resolution, occurrence/frequency, confirmed-appointment
  preservation and automatic-trigger gate tests.
- `astro check`: **0 errors** (11 pre-existing hints).
- Build: **45 pages** built; source integrity and estimator config validation passed.
- `npm run validate`: **2,717 internal links** across 45 pages; SEO, marketing registry, QR decode,
  GTM import and checklist leak checks passed.
- Targeted browser: **9/9 passed** (`admin-customer-file.test.mjs` 1/1,
  `admin-manual-booking.test.mjs` 8/8) including add-on add/remove, unresolved-tax resolution
  POST/UI, desktop and 390px phone width with no horizontal overflow.
- Migration simulation: migrations through `0077`, seeded existing plan/authorization/invoice/
  payment rows, then `0078` + `0079`; **79 migrations**, existing rows preserved, new columns/
  tables/indexes present, **0 foreign-key violations**.
- No live provider calls, production writes, production migrations, deployments, manual Worker
  triggers or customer communications were performed by this work. No production test charges.

## 3. Release preparation status

- Verified production baseline: `main` / `de6c20a`; production Pages deployment
  `2910c094-a05d-4f84-abab-f9101b740d2b`; Preview `03104fab-73d3-47d1-aaf6-e69241c60db7`;
  D1 **77 migrations**, 138 tables, 0 foreign-key violations. Counts: 19 customers, 21 properties,
  22 appointments, 3 recurring plans, 4 invoices, 3 payments, 0 structured payment authorizations,
  0 saved methods.
- Pre-release recoverable export: created outside the repository and independently verified in
  memory via `scripts/backup/verify-d1-export.mjs` — **4,542,546 bytes**, SHA-256
  `74ed6f1ecd3a492c7de3f0e9a3e49c59862093da5d17f85a239306ea557cf425`, 77 migrations, 137
  restorable tables, matching core counts, 0 foreign-key violations. Plaintext export remains
  temporary/private and is not committed; encrypted backup must be produced before production
  apply.
- Migration ordering/compatibility: apply `0078` then `0079`; both additive; no destructive
  backfill; existing financial/customer/signed-document records preserved. Runbook:
  `docs/operations/FINAL-BILLING-RELEASE-RUNBOOK.md`.
- Feature gates: no payment gates enabled; deployment must not set `ADMIN_STRIPE_*` gates as an
  incidental step. `ADMIN_STRIPE_AUTOMATIC_COLLECTION_ENABLED` defaults disabled.
- Existing CI limitation: latest GitHub `validate` runs on `de6c20a` (`50529734551`,
  `50529760257`) failed at the known flaky `admin-usability-corrections.test.mjs` browser wait.
  Local candidate validation passed; no new push/CI/deploy was authorized.
- **Not done pending explicit owner release approval:** production migration apply, push/merge to
  `main`, Pages production deployment, encrypted backup execution.

## 4. Customer onboarding and incident status

- The private owner recovery preview now includes exact admin steps for property correction,
  weekly/service add-on confirmation, duration/first date, revised written confirmation, structured
  authorization, hosted card enrollment, schedule activation, itemized invoice readiness and
  authorized automatic-payment enablement. The previously paid Deep Cleaning invoice and tip remain
  preserved and must never be recharged.
- Production Worker history read-only: latest `2026-12-19` run failed (2 plans scanned, 0 synced,
  2 errors); Plan B's next normal scheduled execution is `2026-12-20T09:00:00Z`. At inspection
  `2026-12-20T00:21Z` it had not occurred; no manual trigger was used. Plan B's February 17
  occurrence and preservation of existing appointments remain to be observed on that normal run.
- Automatic payment status: **disabled/unready** for the affected customer (no structured recurring
  authorization, no saved card, no preference row; old generic signed packet is insufficient).
- Exact owner decisions still outstanding are listed in the private preview and release runbook:
  revised weekly/tax/duration/day/first-date terms; approval of revised written confirmation and
  structured authorization values; migration/deployment approval; and separate approval before
  enabling automatic collection gates.
