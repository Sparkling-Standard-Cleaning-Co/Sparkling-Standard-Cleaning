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

## 6a. Automatic payment preference

The customer file stores a customer-level automatic-payment preference
(`customer_payment_preferences`, migration 0078) and displays actual readiness
from the existing signed `payment_authorizations` and active
`saved_payment_methods`. Enabling requires a verified active authorization linked
to an active saved method for the same customer and preserves service, property,
maximum-amount and after-service scope. Enabling records the preference only; it
never charges the customer, collects old invoices or creates a subscription.
Disabling blocks future off-session submissions before any provider call without
cancelling plans, deleting methods or blocking manual invoice payments. A
processing payment remains represented and is not cancelled by disabling. The
existing `ADMIN_STRIPE_SAVED_CARDS_ENABLED` and
`ADMIN_STRIPE_OFF_SESSION_ENABLED` deployment gates still control whether card
setup and off-session execution are available; the `charge_invoice` action
rechecks the preference, authorization, scope, amount and provider gate before
submission. A single-use authorization becomes `used` after a successful charge;
recurring service charges require a fresh signed authorization until an approved
recurring-authorization schedule workflow exists.

## 7. Admin recurring operations

- Create a plan from the admin **Recurring Plans** view.
- Edit frequency, window, exact start time, duration, crew size and price.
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
