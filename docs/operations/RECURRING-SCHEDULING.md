# Recurring scheduling, employee capacity and replenishment

**Feature gate:** `RECURRING_SCHEDULING_ENABLED` (remains **OFF** until the
release gates in the owner directive pass)
**Timezone:** America/Chicago (branch-local for Tampa)
**Last verified:** 2026-12-19

## 1. Authoritative capacity

`team_members` is the roster. A resource is bookable only when:

- `status = 'active'`
- `is_bookable = 1`
- `booking_resource_id` is non-empty and unique
- the employee is not on time off for that date

Qualifications are independent of login:

- `is_solo = 1` — may work alone.
- `is_lead = 1` — may lead a crew.
- A helper has neither flag. Helpers may fill a second seat but never create an
  independent bookable slot.

Hayli keeps the historical booking resource id `hayli`. Migration
`0017_dynamic_booking_resources.sql` seeds `team_hayli`; the application links
the existing `owner@sparkling-standard.com` account by email without creating a
second login.

`bookingConfig.maxCrewSize` is the per-job crew limit, not the number of
simultaneous independent crews. Capacity is derived from the roster:

| Staffing | Independent jobs |
| --- | --- |
| Hayli alone | 1 |
| Hayli + helper | 1 |
| Hayli + second solo | 2 |
| Lead + helper | 1 |
| Two helpers | 0 |

Adding a qualified employee through the admin roster adds capacity immediately;
no deployment is required.

## 2. Availability and holds

`availabilityForDate` and `availabilityForRange` load the roster from D1 and
pass anchor/qualification data into the pure availability engine. A crew must
contain at least one anchor. Holds reserve the actual employee/time interval and
are stored in the existing durable ledger. A hold is temporary and is never a
confirmed booking.

## 3. Recurrence and the horizon

- Frequencies: weekly, biweekly, monthly (month-end anchored, no cumulative
  drift).
- Horizon: `bookingConfig.maxAdvanceDays` (60 days), evaluated with the same
  timestamp bounds as public availability (`schedulingWindowBounds`). Dates
  outside the rolling window are **deferred**, not failed; they become eligible
  on a later daily run. Exact timestamp boundaries are inclusive.
- Past-cutoff occurrences and a past anchor date without an occurrence require
  owner review and are not silently moved forward.
- First visit may use `first_duration_minutes`; ongoing visits use
  `duration_minutes`.
- Each occurrence tracks its appointment, calendar event, resource ids, status
  and sync error.
- A property needs usable coordinates for scheduling. Valid stored coordinates
  are reused; missing coordinates are geocoded once and persisted, with the
  precision label derived from the actual coordinate state. Invalid or stale
  coordinates fail with a specific persisted plan error.
- Failed lookups are bounded across runs. The property records the attempt count,
  last error and next retry time; retries back off from 6 hours to 24 hours, 72
  hours and then one week, and runs inside a retry window fail with
  `geocoder_backoff` without calling the provider. A successful lookup resets the
  retry state and persists coordinates. Explicitly saving the property resets the
  retry state.
- Existing confirmed occurrences matching the current schedule are skipped
  without availability, geocoding or calendar calls.

## 4. Non-destructive rescheduling

`prepareRecurringScheduleChange` validates every proposed date in the horizon
against qualified employee availability and the live calendar, excluding the
plan's own verified events. A conflict on **any** later occurrence returns the
conflict without changing the plan or any existing booking.

`applyRecurringScheduleChange` writes and verifies the new commitments before
changing the plan row. If an external write fails, it restores the snapshot of
the previous plan and occurrences and reports `rolledBack`. The original
confirmed visits are never erased first.

## 5. Idempotency and calendar safety

- Occurrence ids and calendar references are deterministic.
- Existing confirmed occurrences that match the plan are preserved without
  duplicate writes or provider calls.
- Existing events are inspected before reuse. Found, cancelled, missing,
  authentication-failed and unavailable states are distinguished.
- A missing/cancelled event is reported; unverified authentication/API failure
  is recorded as `calendar_unverified` rather than guessed.
- Events are updated in place when the time or resource assignment changes.
- Superseded occurrences are cancelled only after every desired occurrence has
  been written successfully.
- A plan failure is persisted with a specific reason even when synchronization
  exits early. `next_visit_date` is the earliest actual scheduled occurrence,
  never merely the first desired calendar date.
- The worker records deferred dates (`deferred` in its plan detail) without
  turning them into failures. The admin overview alerts on active unresolved
  plans and on a missing recent worker heartbeat; deferred dates are healthy.
- Acknowledging an alert does not resolve the underlying plan, and a material
  newer failure reopens the same alert.

## 6. Customer paid recurring checkout

`commitConfirmedBooking` is the shared confirmation path. It:

1. resolves/creates the customer and property idempotently;
2. enforces the customer document gate;
3. revalidates the slot and resources;
4. creates/reuses one calendar event by quote reference;
5. creates one D1 appointment by the same reference;
6. links the calendar event;
7. creates the recurring plan once, keyed by `recurring_plans.booking_reference`;
8. syncs future occurrences through the same recurring engine.

Repeated Stripe webhooks and repeated calls do not duplicate the customer,
property, plan, appointment or event. Future conflicts are recorded honestly;
the paid first visit remains confirmed and the plan reports
`partially_scheduled`/`conflict`.

No Stripe subscription or future off-session charge is created by this flow.
Generating or changing the recurring schedule never creates an invoice, payment
or automatic-payment preference.

## 6a. Billing workspace, manual card charges and automatic collection

Migration `0078` (additive, not yet applied to production) provides:

- `customer_payment_preferences` — customer-level automatic-payment preference;
- multiple `saved_payment_methods` metadata (`billing_name`, one active default);
- structured `payment_authorizations` scope (`authorization_kind` one-time or
  recurring, `frequency`, `collection_timing`, `expires_at`, revocation fields);
- `payment_method_enrollments` — hosted Stripe card setup metadata;
- `card_charge_requests` — idempotent manual charge confirmations and outcomes;
- bounded geocoding retry fields on `properties`.

**Customer Billing & Payments workspace.** The customer file shows the billing
profile/financial party, multiple saved cards (brand, masked last four,
expiration, billing name, default status), structured authorizations (kind,
frequency, scope, maximum per charge, collection timing, expiry, revocation,
consumption history and signed text), signed packets, automatic-payment
readiness, open invoices and recent payments.

**Manual card charge.** The workspace provides a preview-then-confirm workflow:
select an active saved card and active authorization; collect an existing open
invoice's authoritative remaining balance or create a new itemized invoice for a
custom amount plus optional tax; preview the server-calculated result; confirm
the exact amount/card with password reauthentication and MFA step-up where
applicable. The provider is called only after finance permission, CSRF, scope,
card ownership, authorization validity, amount limits, collection timing,
duplicate-attempt and deployment-gate checks. Pending/failed/declined/
authentication-required/uncertain outcomes are recorded distinctly; an
uncertain attempt blocks another charge for that invoice until reconciled by
webhook or the explicit reconciliation action. A manual charge never marks an
appointment completed. Adding/changing the default card never authorizes a
charge.

**Separate collection mechanisms.**

- Manual one-time authorized card charge works even when automatic payments is
  OFF, but still requires a valid active authorization, active linked card,
  scope, deployment gate and reauthentication.
- Manual existing-invoice card collection follows the same authorization rules;
  it is not blocked by automatic-payment OFF.
- System-initiated automatic recurring collection is isolated in
  `collectAuthorizedInvoiceAutomatically`: it requires automatic preference ON,
  a verified **recurring** authorization (never a one-time authorization),
  completed service, finalized open invoice, active linked card, scope/limits/
  validity, deployment gate and idempotent request identity. **No trigger is
  wired or active.** Enabling automatic payments remains preference-only and
  never charges, collects old invoices or creates a subscription.

**Single-use versus recurring.** A one-time authorization becomes `used` after
one successful charge. A recurring authorization remains active within its
frequency, scope, per-charge maximum and expiration until revoked or expired.
Disabling automatic payments does not revoke the underlying authorization.

**Proposed automatic collection policy (owner decision required before
activation).** Eligible service is completed; the matching invoice is finalized;
the recurring authorization is active and covers the service/property/timing and
maximum; automatic-payment preference is ON; an active saved method is linked;
and one idempotent attempt is recorded before provider submission. Before
activating any trigger the owner must approve collection timing, recurring
authorization-document terms/values, deployment gates, retry/failure policy and
notification/receipt rules. The existing `ADMIN_STRIPE_SAVED_CARDS_ENABLED` and
`ADMIN_STRIPE_OFF_SESSION_ENABLED` deployment gates still control card setup and
off-session execution.

## 6b. Recurring add-ons and authorization occurrence controls

Migration `0079_recurring_plan_addons_and_collection_controls.sql` (local, additive, not yet
applied to production) adds:

- `recurring_plan_addons`: history-preserving recurring line items with name, optional item code,
  quantity, unit price, per-item duration, tax treatment (`unresolved` by default, or `taxable` /
  `exempt`), active/removed state and replacement linkage;
- `payment_authorizations.recurring_plan_id` and `first_charge_date`;
- `card_charge_requests.service_occurrence_key`;
- `payments.service_occurrence_key` and `service_date`;
- partial unique indexes preventing duplicate active/settled payment attempts or charge requests
  for the same service occurrence. Legacy rows use empty occurrence keys and remain valid.

**Recurring add-ons.** Admin -> Recurring Plans shows each plan's base cleaning price, active
add-ons and total price per visit. A plan's base price remains in `recurring_plans.ongoing_price_cents`;
add-ons are separate line items. Add/remove operations affect future visits only and preserve
removed/replaced rows for history. Add-on duration is added to both ongoing and first-visit
scheduling duration without baking it into the stored base plan duration. Appointment notes and
the Google Calendar event description include the add-on summary. Removing or replacing an add-on
runs the normal schedule sync so future durations/events are reconciled; unresolved or failed
scheduling is reported instead of hidden.

**Itemized invoice.** Creating an invoice for a completed recurring appointment uses the plan's
base price plus active add-ons as separate `invoice_lines` rows (`service` plus `extra` lines).
Tax is not guessed or auto-calculated; add-on tax treatment remains explicit/owner-confirmed and
any tax is added only through an authorized financial action. Existing invoices and signed
documents are never rewritten by add-on changes.

**Recurring authorization enforcement.** A recurring authorization now requires a linked
recurring plan, matching frequency/service/property, a per-charge maximum, expiration and first
eligible charge date. Collection under it additionally requires a completed appointment linked to
that plan and an identifiable service occurrence. The same completed occurrence (including a
supplemental invoice) cannot be charged twice; a second occurrence within the authorized frequency
interval is rejected; service dates before the first eligible charge date, expired/revoked
authorizations, out-of-scope charges and over-maximum charges are rejected before any provider
submission. Manual one-time charges remain separate and are not blocked by automatic payments OFF.

**Automatic collection remains not activated.** `collectAuthorizedInvoiceAutomatically` is still
prepared but not wired to any worker, cron, invoice event or admin action. Enabling automatic
payments remains preference-only: no charge, existing-invoice collection or Stripe subscription.
Before activation, the owner must approve the collection timing policy, recurring authorization
terms/values, failure/retry and notice/receipt rules, and deployment gates
(`ADMIN_STRIPE_SAVED_CARDS_ENABLED`, `ADMIN_STRIPE_OFF_SESSION_ENABLED`).

**Release gate.** Production remains at 77 migrations. Apply migrations `0078` and `0079` only
after owner approval, a verified encrypted D1 export/backup and the documented deployment
sequence. Both migrations are additive and do not backfill or rewrite financial history; existing
plans, invoices, payments, signed documents and authorizations remain preserved. Rollback uses
D1 time-travel/verified restore or forward repair without deleting payment/audit history.

## 7. Admin recurring operations

- Create a plan from the admin **Recurring Plans** view.
- Edit frequency, window, exact start time, base cleaning duration, crew size and base cleaning
  price per visit.
- Add recurring items (name, optional code, quantity, unit price, duration and tax treatment);
  remove items prospectively while preserving add-on history; totals and future durations update
  through the normal schedule sync.
- Pause, resume, cancel or complete a plan.
- Assign/remove employees on confirmed jobs; the capacity and onboarding gates
  are revalidated.
- Confirmed admin recurring appointments create calendar events and D1
  appointments; future occurrences are synchronized.

## 8. Daily replenishment Worker

`workers/recurring-replenish/` contains a daily Cloudflare Worker using the
existing D1 database and Google Calendar credentials. It claims one durable run
per Central date in `recurring_worker_runs`, reconciles active plans and records
conflicts/errors. Cron `0 9 * * *` UTC is early morning Central.

Deployment requires the owner to fill the existing production D1 database id and
add the existing secrets; those values are intentionally not committed. See
`workers/recurring-replenish/README.md`.

## 9. Release gate

Do not enable `RECURRING_SCHEDULING_ENABLED` until:

- employee capacity and Hayli's linked profile are verified in production;
- admin recurring creation and non-destructive rescheduling are verified;
- the document/signature gates are configured as intended;
- the daily Worker is deployed and its trigger is observed;
- the recurring lifecycle, capacity and customer recurring tests pass;
- a controlled real-calendar create/update/cancel test succeeds.

Normal one-time bookings remain available while recurring writes are gated.
