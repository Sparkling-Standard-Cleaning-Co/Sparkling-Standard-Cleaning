# Recurring scheduling, employee capacity and replenishment

**Feature gate:** `RECURRING_SCHEDULING_ENABLED` (enabled for production)
**Timezone:** America/Chicago (branch-local for Tampa)
**Last verified:** 2026-12-25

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
  owner review and are not silently moved forward. In the plan editor, choose the
  next intended future service date and save; historical visits, invoices and
  payments remain unchanged.
- An owner may optionally pin assigned crew (`recurring_plans.assigned_team_member_ids`).
  When selected, the crew must match the plan crew size and be active, bookable and
  belonging to the branch; availability uses only those resources. Leaving every
  crew box unchecked preserves automatic roster selection.
- Configuration-only saves (for example base price) do not revalidate or move a
  stale historical anchor, and report that scheduling still needs attention when
  applicable. Only actual schedule/crew changes invoke non-destructive rescheduling.
- Conflict responses include a specific actionable error code instead of a generic
  HTTP 409: `recurring_anchor_in_past_unscheduled`, `recurring_assigned_crew_count`,
  `recurring_assigned_crew_unavailable` or `recurring_schedule_conflict`.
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
  validity, deployment gate and idempotent request identity. The gated lifecycle
  hook is `attemptAutomaticInvoiceCollection` (see 6b): it is connected only to
  newly created finalized itemized invoices for completed recurring visits and
  is disabled by default by `ADMIN_STRIPE_AUTOMATIC_COLLECTION_ENABLED`.
  Enabling automatic payments remains preference-only and never charges,
  collects old invoices or creates a subscription.

**Single-use versus recurring.** A one-time authorization becomes `used` after
one successful charge. A recurring authorization remains active within its
frequency, scope, per-charge maximum and expiration until revoked or expired.
Disabling automatic payments does not revoke the underlying authorization.

**Automatic collection lifecycle (gates enabled for production on 2026-12-25).**
The approved policy is: completed eligible appointment -> finalized itemized
invoice -> verified recurring payment authorization -> automatic payment
preference enabled -> authorized saved card -> idempotent collection attempt ->
payment reconciliation and receipt. `attemptAutomaticInvoiceCollection` connects
that lifecycle only after a newly finalized completed-visit invoice is created
in `invoiceForAppointment`. It requires the explicit
`ADMIN_STRIPE_AUTOMATIC_COLLECTION_ENABLED=true` gate in addition to
`ADMIN_STRIPE_SAVED_CARDS_ENABLED` and `ADMIN_STRIPE_OFF_SESSION_ENABLED`, an open
finalized invoice, completed linked appointment/occurrence, resolved add-on tax
snapshot, automatic preference ON, verified recurring authorization linked to
the plan and an active saved card. Schedule generation and previously existing
invoices never trigger collection. The attempt is idempotent and receipt delivery
is idempotent; the Stripe webhook also delivers an idempotent receipt for
duplicate succeeded events. Enabling the deployment gates changes no customer
preference, authorization, price, date or invoice. At activation production held
0 automatic-payment preferences, 0 payment authorizations, 0 saved payment
methods, 0 enrollments, 0 card-charge requests and no open invoice, so enabling
the gates could not collect an existing balance. The Admin billing workspace
shows all three deployment gates.

## 6b. Recurring add-ons and authorization occurrence controls

Migrations `0078_customer_automatic_payments_and_geocode_backoff.sql`,
`0079_recurring_plan_addons_and_collection_controls.sql` and
`0080_recurring_plan_assigned_crew.sql` (additive, applied to production) add
customer automatic-payment preferences/authorizations/attempts, add-ons and
idempotency controls, immutable visit snapshots and optional recurring-plan
assigned crew. Migration 0079 adds:

- `recurring_plan_addons`: history-preserving recurring line items with name, optional item code,
  quantity, unit price, per-item duration, tax treatment (`unresolved` by default, or `taxable` /
  `exempt`), active/removed state and replacement linkage;
- `payment_authorizations.recurring_plan_id` and `first_charge_date`;
- `card_charge_requests.service_occurrence_key`;
- `payments.service_occurrence_key` and `service_date`;
- `appointments.recurring_snapshot_json` and `invoices.recurring_snapshot_json` for immutable
  visit scope, price, add-on descriptions/quantities/durations and tax-treatment snapshots;
- partial unique indexes preventing duplicate active/settled payment attempts or charge requests
  for the same service occurrence. Legacy rows use empty occurrence keys and remain valid.

**Recurring add-ons and immutable visit snapshots.** Admin -> Recurring Plans shows each plan's
base cleaning price, active add-ons and total price per visit. A plan's base price remains in
`recurring_plans.ongoing_price_cents`; add-ons are separate line items. Add/replace/remove
operations preserve removed/replaced rows for history and capture any missing legacy appointment
snapshots before changing scope. New appointments store `recurring_snapshot_json` capturing base
price/duration and each add-on's name, code, quantity, unit price, duration and tax treatment.
Existing confirmed appointments are preserved unchanged by routine sync/add-on changes (including
their time, duration, notes, calendar event and billing snapshot); new/unscheduled occurrences use
the updated configuration. Explicit future-series schedule changes retain their existing validated
path. Appointment notes and Google Calendar descriptions include the add-on summary.

**Itemized invoice and tax resolution.** Creating an invoice for a completed recurring appointment
uses the immutable appointment snapshot as separate `invoice_lines` rows (`service` plus `extra`)
and copies the snapshot into `invoices.recurring_snapshot_json` and `tax_snapshot_json`. Later
add-on or plan-price changes never alter a previously completed visit's invoice. Unresolved add-on
tax treatment blocks invoice creation with `recurring_addon_tax_unresolved` and blocks manual or
automatic collection before provider submission. Admin -> Recurring Plans shows the affected
visits and lets the owner resolve each add-on to `Taxable` or `Exempt`; resolution updates only
tax metadata, never price, quantity, description or duration. No tax amount is guessed or
auto-calculated. Existing invoices and signed documents are never rewritten by add-on changes.

**Recurring authorization enforcement.** A recurring authorization now requires a linked
recurring plan, matching frequency/service/property, a per-charge maximum, expiration and first
eligible charge date. Collection under it additionally requires a completed appointment linked to
that plan and an identifiable service occurrence. The same completed occurrence (including a
supplemental invoice) cannot be charged twice; a second occurrence within the authorized frequency
interval is rejected; service dates before the first eligible charge date, expired/revoked
authorizations, out-of-scope charges and over-maximum charges are rejected before any provider
submission. Manual one-time charges remain separate and are not blocked by automatic payments OFF.

**Automatic collection is gated by explicit deployment flags.**
`attemptAutomaticInvoiceCollection` is wired only to newly created finalized invoices for
completed recurring visits in `invoiceForAppointment` and runs only when
`ADMIN_STRIPE_AUTOMATIC_COLLECTION_ENABLED === 'true'` in addition to the existing
saved-card/off-session gates, verified recurring authorization, automatic preference ON, active
saved card and resolved snapshot tax. It returns/skips cleanly and records audit when
prerequisites are missing; it never falls back to manual charges or creates a Stripe subscription.
The owner explicitly approved enabling all three production gates on 2026-12-25 after a verified
encrypted backup and a zero-balance/zero-authorization readiness inspection. No Stripe
subscription is created and each customer still requires an explicit separate preference and
signed authorization.

**Release state (2026-12-25).** Production is at 81 migrations. Migrations `0078`, `0079`,
`0080` and `0081` were applied after verified encrypted D1 exports/backups and the documented
deployment sequence. The migrations are additive and do not backfill or rewrite financial
history; existing plans, invoices, payments, signed documents and authorizations remain
preserved. Migration `0081` records source signing-request/signature provenance, reconciling
administrator, timestamp and evidence JSON for structured payment authorizations and
Stripe-reconciled saved methods. Rollback uses D1 time-travel/verified restore or forward
repair without deleting payment/audit history.

## 6c. Existing signed payment authorization reconciliation

Existing customers are not automatically treated as new e-signature customers. The
Customer File → **Existing signed authorizations & Stripe saved cards** panel reviews
previously executed signing packets and their individual signed payment authorization
documents against the selected recurring plan and collection timing.

- The server evaluates the actual signed document text (not a successful payment and not
  a UI claim) for explicit customer/property/service, frequency, per-charge maximum,
  collection timing, expiration and first eligible charge date. Generic templates without
  those values or mismatching terms do not cover the arrangement.
- If the existing executed document covers an active plan, the owner/finance user can
  verify and link it. Migration `0081` records the source signing request, source
  signature, document SHA-256, reconciling administrator, timestamp and evidence JSON.
  The original signed document, signature, execution date and audit trail are copied only
  as immutable reference evidence and are never altered.
- If terms are missing or differ, the owner can prefill the existing authorization request
  form with the current plan frequency, amount, service, property, first charge date and
  timing. Nothing is sent until the owner confirms the maximum per charge and expiration
  and creates the signing link. No duplicate signing request is created automatically.
- The Stripe inspection view checks the existing Stripe Customer association and lists
  cards already attached to that customer plus past successful payments. A prior
  successful one-time Checkout payment is not evidence of saved-card consent. Only an
  existing attached, unexpired card verified against the same Stripe Customer can be
  reconciled into `saved_payment_methods` (source `stripe_reconciliation`, provenance
  JSON, no fabricated consent record, no charge). If none is eligible, the existing
  Stripe-hosted enrollment workflow remains the path.
- No reconciliation action changes `customer_payment_preferences`, enables automatic
  payments, sends customer email, or performs a charge.

## 7. Admin recurring operations

- Create a plan from the admin **Recurring Plans** view.
- Open **Edit schedule & recurring pricing** to change frequency, window, exact start time, base
  cleaning duration, crew size, optional assigned crew, base cleaning price per visit and status.
- Saving a price-only or other configuration-only change does not fail with an HTTP 409 when the
  saved anchor is stale; the plan reports that scheduling still needs attention without changing
  historical dates. Saving actual schedule or crew changes validates the full future horizon and
  returns a specific actionable error on conflict. A past anchor with no occurrence explains that
  the owner must choose the next intended future service date; the original plan, visits and
  invoices remain unchanged until the owner saves a valid future date.
- Add recurring items (name, optional code, quantity, unit price, duration and tax treatment);
  resolve unresolved add-on/visit tax treatment; remove items prospectively while preserving add-on
  history; totals and future durations update for new occurrences without changing confirmed
  appointments.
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
