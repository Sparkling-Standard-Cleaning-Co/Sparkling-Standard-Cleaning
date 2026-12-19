# Recurring scheduling acceptance, customer reconciliation and automatic payment control

Date: 2026-12-19
Branch: `production-safe`
Baseline commit: `de6c20ada43987515359d286da2d0416d29b20ce` (`main` and `production-safe` identical at start)

This record is redacted: no customer name, address, contact details, invoice number or payment
identifier is reproduced here. The private owner recovery preview is kept outside the repository.

## 1. Production state inspected (read-only)

- Production D1: **77 applied migrations**; no migration applied by this work.
- Production Pages deployment: `2910c094-a05d-4f84-abab-f9101b740d2b` (main at `de6c20a`).
- `production-safe` Preview: `03104fab-73d3-47d1-aaf6-e69241c60db7` (at `de6c20a`).
- Recurring Worker `sparkling-standard-recurring`: present on the account; latest reported
  deployment created 2026-11-01T23:34:42Z (version `5880b78e-3e8f-412a-b0b9-5412b28b3fac`); the
  Worker only holds a bearer token and calls the protected Pages endpoint
  `POST /api/internal/recurring-replenish` (daily run history confirms the `0 9 * * *` UTC cron
  has been firing). The Worker source has not changed since 2026-11-01; the corrected application
  endpoint is deployed through Pages (`de6c20a`, deployment `2910c094...`), so the next normal
  scheduled run will execute the corrected engine.
- Daily run history through `2026-12-19T09:00:06Z`: 2026-12-18 completed; 2026-12-19 failed on
  the pre-fix code (Plan A exception `recurring_property_location_missing`; Plan B
  `partially_scheduled` with `2027-02-17:slot_unavailable`). The 2026-12-20 09:00 UTC run had not
  yet occurred during this session and was **not** manually triggered.
- Plan A (affected customer): active, biweekly, morning 08:30, 240 minutes, anchor 2026-12-18,
  sync state still `pending` with blank error, zero occurrences and zero appointments, property
  coordinates NULL, stored precision `exact` (inconsistent with missing coordinates).
  The initial Deep Cleaning invoice is paid in full with a card payment and receipt; no linked
  appointment/job record exists for that initial service. The executed recurring packet records
  biweekly service at $200 per visit, an arrival window of 9:00 a.m. and a 2026-12-18 service
  date. The packet includes generic Recurring Payment Authorization and Saved Payment Method
  Authorization signatures but no customer-specific maximum, expiration, schedule values or
  structured `payment_authorizations` record; no saved payment method exists.
- Plan B: active, biweekly Wednesday 08:30, 270 minutes, existing confirmed appointments
  preserved; state unchanged since the failed 2026-12-19 run; property coordinates are NULL and
  will be geocoded once and persisted by the next allowed run.
- No production records, appointments, invoices, payments, cards, messages, Worker runs, Pages
  deployments or Cloudflare settings were modified. No live charge, SetupIntent, geocoding,
  calendar or email request was made.

## 2. Implemented locally (not deployed)

### Automatic payment control

- `migrations/0078_customer_automatic_payments_and_geocode_backoff.sql` adds:
  - `customer_payment_preferences` (customer-level ON/OFF preference, linked authorization,
    enabled/disabled actor and timestamps, updated timestamp);
  - bounded geocoding retry fields on `properties` (`geocode_attempts`,
    `geocode_last_attempt_at`, `geocode_next_attempt_at`, `geocode_last_error`).
  - **Migration is not applied to production.** It requires the owner's production approval and
    verified-backup procedure before applying.
- `src/lib/admin/automatic-payments.ts` computes actual readiness from active
  `payment_authorizations`, `saved_payment_methods`, the customer/financial-party Stripe
  association, last payment, pending/processing payment, outstanding invoices and active
  recurring plans. Enabling requires a verified active authorization linked to an active saved
  payment method for the same customer and keeps service, property, maximum-amount and
  after-service scope. Enabling records only the preference and audit history; it never calls
  Stripe, charges, collects old invoices or creates a subscription. Disabling is server-enforced
  and preserves plans, invoices, authorization, saved methods and manual payments.
- `functions/api/admin/payment-authorizations.ts` adds
  `set_automatic_payments` / `enable_automatic_payments` / `disable_automatic_payments` with
  finance write permission, CSRF, strict customer/branch scope and MFA step-up on enable.
  Read access (`GET`) now enforces customer/branch scope.
- `functions/api/admin/customers.ts` includes the actual `automaticPayments` state plus deployment
  gate booleans in the Customer File response.
- `src/scripts/admin.ts` renders **Customer File → Billing & Payments → Automatic payments**:
  ON/OFF, authorization state (Verified/Unverified/Revoked/Expired/Used), payment method state and
  masked brand/last4 only, applicable service/property/maximum/timing scope, last payment result,
  outstanding invoices, processing notice, missing prerequisites, deployment gate state and the
  direct Enable/Disable action. It also reports accurate off-session failure and processing states.
- `src/lib/admin/stripe-billing.ts`:
  - rechecks preference, active authorization, saved method, customer/financial-party Stripe
    association, scope, maximum and invoice state immediately before provider submission;
  - records pending/failed payment attempts and prevents sequential/concurrent duplicate
    submission;
  - handles `succeeded`, `processing`, `requires_action` and failure honestly without marking an
    unpaid invoice paid;
  - reconciles `payment_intent.succeeded` / `payment_intent.payment_failed` /
    `payment_intent.canceled` off-session webhooks idempotently and tolerates repeated/out-of-order
    delivery (`functions/api/stripe-webhook.ts`);
  - marks the single-use authorization `used` only after a successful charge; no receipt or
    collection action is triggered by enabling the preference.
- Deployment gates `ADMIN_STRIPE_SAVED_CARDS_ENABLED` and
  `ADMIN_STRIPE_OFF_SESSION_ENABLED` remain authoritative; no gate was enabled.
- No Stripe SDK package is installed in this repository; Stripe is called through the existing
  direct REST API helper. Stripe behavior was checked against current official documentation
  (Checkout `setup_future_usage`, SetupIntent off-session usage, PaymentIntent off-session and
  `requires_action` handling).
- There is no scheduled automatic collection trigger or Stripe subscription in the existing
  architecture. The only current off-session trigger is the admin “Charge saved card after
  service” action. No new collection timing policy was introduced.

### Bounded failed-geocoding recovery

- `src/lib/admin/recurring-schedule.ts` reuses stored coordinates, geocodes missing coordinates
  once and persists them, and now records failed lookups with bounded retry delays:
  6 hours, 24 hours, 72 hours, then one week maximum. Runs inside the retry window return
  `geocoder_backoff` without calling the provider. A successful lookup resets attempts; saving or
  editing the property in `src/lib/admin/crm.ts` resets the retry state.
- A past unscheduled anchor remains owner-review blocked and does not geocode, schedule or bill.
- Existing corrected behavior (shared timestamp horizon, deferred dates healthy, owner-review
  protection, existing appointment preservation, retry/concurrency safety, worker heartbeat,
  admin recovery controls, alerts) remains intact.

## 3. Focused verification

- Unit full suite: **1,316 tests — 1,315 passed, 1 pre-existing skip, 0 failed**.
  New focused tests: 10 automatic-payment tests (`tests/automatic-payments.test.ts`) covering
  P01-P20; 2 frequency tests (`tests/recurring-lifecycle.test.ts`) covering F01-F07; 2 recurring
  integrity tests (`tests/recurring-integrity.test.ts`) covering bounded geocoding and past
  anchor protection (R03/R04/R06/R07); existing R01/R02/R05 tests remain green.
- Targeted tests run: see final report counts.
- `astro check`: **0 errors** (11 pre-existing hints).
- Build: **45 pages** built.
- `npm run validate`: **2,717 internal links** across 45 pages resolve; SEO, marketing registry,
  QR verification and checklist leak checks pass; source integrity passed.
- Browser: `tests/browser/admin-customer-file.test.mjs` passed (desktop 1280px and mobile 390px;
  automatic-payment card displayed, toggled ON/OFF through the mocked admin API, no mobile
  horizontal overflow, zero page errors).
- Known pre-existing flaky browser test: CI runs `50529734551` and `50529760257` both passed the
  validation job and failed only in `tests/browser/admin-usability-corrections.test.mjs` at the
  `waitForFunction` around line 329 (reported at line 311). The full browser suite was not
  repeatedly rerun.

## 4. Provider and production call counts

- Stripe live/test API calls: **0**.
- Google Geocoding/MapMap calls: **0**.
- Google Calendar calls: **0**.
- Resend calls: **0**.
- Manual production Worker triggers: **0**.
- Production writes: **0**.
- Read-only inspections: production D1 SELECTs, Pages deployment list, Worker deployments list,
  GitHub run status, and repository tests with mocked providers/isolated SQLite fixtures.

## 5. Remaining owner actions / limitations

1. Approve and apply migration `0078` with the existing verified-backup procedure before deploying
   the code that uses it; production remains at 77 migrations.
2. Decide the affected customer's weekly day/time, first service date, negotiated price and
   holiday handling; approve the customer-facing frequency confirmation and structured Recurring
   Payment Authorization (per-charge maximum, expiration/authorization period, first charge date,
   collection timing). The signed generic template is not sufficient; no historical authorization
   was fabricated.
3. Have the customer save a card through the approved hosted setup path and verify the saved
   payment method; then review the Customer File Billing & Payments readiness. Automatic payments
   remains OFF until prerequisites are verified.
4. Repair the property location and update the plan only after the owner's decisions; observe the
   next normal scheduled Worker run for Plan B's February 17 occurrence (not manually triggered).
5. Separately approve a collection timing policy/trigger and deployment gates if automatic future
   charging is desired. This work does not implement a new automatic billing trigger and does not
   establish a Stripe subscription.
