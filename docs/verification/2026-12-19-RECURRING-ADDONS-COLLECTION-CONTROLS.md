# Recurring add-ons, completed-visit itemization and collection occurrence controls

> Historical milestone record for commit `bdb132f`. Later final-acceptance changes add immutable appointment/invoice snapshots, tax-resolution actions and a gated-by-default automatic collection hook; see `docs/verification/2026-12-19-FINAL-BILLING-ACCEPTANCE.md`.

Date: 2026-12-19
Branch: `production-safe`
Baseline local commit: `2398a08e0b1a3eb88fa45422e930e50a5b66867b`
Production application baseline: `de6c20ada43987515359d286da2d0416d29b20ce` (`main`)
Production D1: **77 migrations** (migrations `0078` and `0079` remain local/unapplied)

This record is redacted: no customer name, address, contact detail, payment identifier or
provider identifier is reproduced here. The private owner recovery preview remains outside the
repository.

## 1. Implemented locally

### Recurring plan add-ons

- Added `migrations/0079_recurring_plan_addons_and_collection_controls.sql` with
  `recurring_plan_addons`: history-preserving recurring line items containing optional item code,
  name, quantity, unit price, per-item duration, explicit tax treatment
  (`unresolved` default, `taxable` or `exempt`), active/removed state, replacement linkage, creator,
  timestamps and removal date.
- Added `src/lib/admin/recurring-addons.ts`: branch-scoped add/replace/remove operations, active
  and historical listing, total price/duration helpers, duration validation (cleaning plus add-ons
  cannot exceed 600 minutes per visit) and itemized recurring invoice line builder.
- Replaced/removed rows are deactivated with `removed_at` and preserved; replacement records link
  to the previous add-on. Existing issued invoices, signed documents, payments and historical rows
  are never rewritten.
- Recurring plan list responses include active add-ons, add-on total, total per-visit price, add-on
  duration and total duration. Admin -> Recurring Plans shows the breakdown and provides
  **Add recurring item** and **Remove add-on** controls.
- Recurring schedule duration adds active add-on duration to both first and ongoing visits without
  writing the inflated total back into the plan's base duration. Appointment notes and Google
  Calendar event descriptions include the add-on summary.
- Editing a plan now exposes frequency and base cleaning price alongside the schedule controls;
  price edits preserve the current next scheduled visit.
- A completed recurring appointment invoice now itemizes the base cleaning as a `service` line and
  each active add-on as an `extra` line. The invoice total equals base + add-ons. Tax is not guessed
  or auto-calculated; add-on tax treatment remains explicit and owner-confirmed.

### Authorization scope and occurrence controls

- Added `payment_authorizations.recurring_plan_id` and `first_charge_date`.
- A recurring structured authorization now requires a linked recurring plan, matching frequency,
  matching service and property, per-charge maximum, expiration and a valid first eligible charge
  date. The signing text records the first eligible charge date and that only one charge is
  permitted per completed visit.
- Added `card_charge_requests.service_occurrence_key`, `payments.service_occurrence_key` and
  `payments.service_date`, with partial unique indexes preventing duplicate active/settled payment
  attempts or charge requests for the same occurrence.
- Collection under a recurring authorization requires a completed appointment linked to that
  authorization's plan and an identifiable service occurrence. The same occurrence cannot be
  charged twice, including through a supplemental invoice. Service dates before the first eligible
  charge date, charges inside the authorized frequency spacing, out-of-scope charges, expired or
  revoked authorizations and over-maximum charges are rejected before provider submission.
- Manual one-time charges, manual invoice payments and separately authorized card charges remain
  independent of the automatic-payment preference.

### Automatic collection remains inactive

- `collectAuthorizedInvoiceAutomatically` remains prepared but is not wired to any worker, cron,
  invoice event or admin action.
- Enabling automatic payments remains preference-only: no charge, no collection of old invoices and
  no Stripe subscription. Both deployment gates remain authoritative and were not enabled.
- Owner approval is still required for collection timing, recurring authorization wording/values,
  retry/failure handling, notification/receipt rules and activation of any trigger.

## 2. Migration release review

- Both `0078` and `0079` are additive. `0078` adds customer payment preferences, saved-method
  fields, structured authorization columns, enrollment/charge request tables and geocoding retry
  fields. `0079` adds add-on and occurrence-control tables/columns/indexes.
- Existing plans, authorizations, invoices and payments remain valid; legacy rows receive safe
  defaults (`one_time`, `after_service`, empty occurrence key/service date, null plan/first charge
  date). No destructive backfill or rewrite is performed.
- Simulated baseline migration review: applied migrations through `0077`, seeded existing plan,
  authorization, invoice and payment rows, then applied `0078` and `0079`. Result: 79 migrations,
  existing rows preserved, add-on table and occurrence indexes present, zero foreign-key
  violations.
- Required production sequence before deployment: owner approval -> verified encrypted D1
  backup/export -> apply `0078` and `0079` -> verify migration count and foreign-key check ->
  deploy code -> verify protected endpoints remain auth-gated. Rollback: restore the verified D1
  export or use time-travel/forward repair; do not delete payment, authorization, invoice or audit
  history.

## 3. Verification

- Full unit suite: **1,338 tests — 1,337 passed, 1 pre-existing skip, 0 failed**.
- Focused recurring/collection unit files (`recurring-addons`, `recurring-integrity`,
  `recurring-lifecycle`, `automatic-payments`, `card-charges`): **61/61 passed**.
- New focused tests cover add-on pricing/duration/history, itemized recurring invoice generation,
  authorization plan/frequency/scope requirements, duplicate completed-visit blocking, first
  charge date enforcement and frequency spacing.
- `astro check`: **0 errors** (11 pre-existing hints).
- Build: **45 pages** built; source integrity and estimator config validation passed.
- `npm run validate`: **2,717 internal links** across 45 pages; SEO, marketing registry, QR
  decoding, GTM import artifacts and checklist leak checks passed.
- Browser verification:
  - `tests/browser/admin-customer-file.test.mjs`: **1/1 passed** (billing workspace baseline).
  - `tests/browser/admin-manual-booking.test.mjs`: **8/8 passed**, including the new recurring
    add-on UI test at desktop and 390px phone width (base + total display, add form POST, remove
    confirmation/history copy, no horizontal overflow).

## 4. Provider and production call counts

- Live/test Stripe calls: **0**.
- Geocoding/MapMap/Google Calendar calls: **0**.
- Resend calls/customer messages: **0**.
- Production writes, migrations applied, deployments or manual Worker triggers: **0**.
- Read-only production baseline from the prior verified session retained: 77 migrations, production
  deployment on `de6c20a`; next normal scheduled Worker run still to be observed, not triggered.

## 5. Remaining owner decisions and gaps

1. Confirm the affected customer's revised weekly arrangement: base cleaning **$185**, Vehicle
   Interior Refresh **$50** each for two vehicles (**$285** total per visit), whether both vehicle
   items recur weekly, tax treatment, exact service day/start time, first service date, duration,
   holiday handling and arrival instructions. Preserve the executed biweekly **$200** signed
   agreement; prepare a written frequency/service-scope confirmation through the existing approved
   document composer.
2. Approve and apply migrations `0078`/`0079` only after the verified-backup procedure, then deploy
   the local commits (no push/deploy was performed here).
3. Approve the structured Recurring Payment Authorization values for the revised arrangement,
   obtain customer signature, complete hosted card setup, then verify Authorization Verified and
   Payment method Available before enabling automatic payments.
4. Decide the collection timing/trigger policy and deployment gates. No automatic trigger is active.
5. Observe Plan B through the next normal scheduled Worker run; do not manually trigger production.
6. Add-on wording in signed customer documents is not automatically injected into the existing
   document composer; the owner must generate the approved written confirmation using the existing
   workflow. Tax treatment for vehicle add-ons remains `unresolved` until owner confirmation; no
   tax is auto-applied.
