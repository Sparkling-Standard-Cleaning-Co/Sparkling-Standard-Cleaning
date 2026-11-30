# Booking reliability hardening - 2026-11-30

## Scope

This follow-up closes the reliability items left after the 2026-11-29 residential availability
incident:

1. verify and correct planning-capacity propagation into customer recurring plans;
2. add a scheduled, token-protected booking-availability probe that reuses the existing
   operational alert and recovery path;
3. add one controlled owner/admin alert-routing test capability;
4. preserve the historical incident as an unproven transient trigger, not a proven provider
   outage or a proven customer-abandonment event.

This work does **not** change pricing, checkout mathematics, bookings, holds, calendar records,
customer records, documents, payroll, gifts, promotions, authentication, schema or the public
estimator UI. It does not repeat the broad incident-repair test campaign.

## Scheduling consistency finding and correction

**Confirmed before correction:** `syncRecurringPlan()` called `availabilityForDate()` without
`planningCapacity`. The initial paid booking used public planning capacity, but future recurring
occurrences used real-roster rules. With one real anchor and a two-person crew (or a zero-anchor
transient), the initial booking could succeed while future generation failed or stayed partially
scheduled.

**Correction:**

- plans created from a real customer booking (`booking_reference` present) now pass
  `planningCapacity: true` into recurring availability checks;
- owner-created recurring plans keep real-roster rules so an administrator sees genuine staffing
  conflicts instead of a synthetic crew;
- future recurring appointments that use a planning crew are written
  `staffing_pending = 1` with a clear staffing reason;
- when a later sync obtains real resources, the recurring appointment clears the pending state and
  persists the real assignment;
- an owner reschedule of a customer-originated occurrence follows the same policy.

This is intentionally narrower than changing every admin scheduling path. It preserves the
existing owner-review semantics while making the customer journey internally consistent.

## Proactive monitoring

New endpoint: `functions/api/internal/booking-health.ts`.

- Authentication: existing `OPS_ALERT_TOKEN` bearer token, constant-time comparison.
- Input: POST only; validated action and `runKey`.
- Probe: one fixed public Pensacola point, two days ahead, 120 minutes, one crew, minimum planning
  capacity enabled.
- Classification:
  - `healthy` - service returned at least one public start window;
  - `capacity_full` - service returned successfully but no public slot was available (including a
    genuinely fully booked or closed day);
  - `degraded` - the service failed or returned a systemic reason.
- Alerting: degraded probes call the existing `recordAvailabilityFailure()` path with immediate
  alerting and a six-hour email dedupe; healthy/capacity-full probes resolve any active incident and
  preserve the existing recovery-email behavior.
- Safety: the probe never creates a booking, hold, calendar event or customer record. It records
  no customer address or event detail.
- Abuse control: token authentication plus a D1-backed five-minute probe guard and duplicate
  `runKey` suppression.
- Test capability: an explicit `test_notification` action sends one controlled message through the
  existing critical admin/owner routing. It records actual provider outcomes and states clearly that
  provider acceptance is not inbox-delivery proof.
- Endpoint-failure detection: the workflow captures the HTTP status and validates JSON. A 401,
  timeout, non-200 response or malformed payload fails the run. If the endpoint is still reachable,
  a fallback `monitor_failure` action records a `monitor_endpoint_failure` operational incident and
  attempts the owner/admin alert. If the endpoint itself is unreachable, the failed GitHub run is
  the independent failure signal and the next scheduled probe retries.

New workflow: `.github/workflows/booking-health.yml`.

- Scheduled every two hours (`17 */2 * * *`) and manually dispatchable.
- Uses the existing `OPS_ALERT_URL` repository variable and `OPS_ALERT_TOKEN` repository secret.
- Manual `test_notification` input sends at most one controlled test.
- No GitHub checkout, build or dependency installation is required.

Admin overview wording now distinguishes a scheduled probe from a customer availability failure.

## Verification performed locally

Command and result:

- `node --import ./tests/helpers/no-live-email.mjs --test tests/booking-health-endpoint.test.ts
  tests/booking-availability-monitor.test.ts tests/recurring-lifecycle.test.ts`
  - **23 tests, 23 passed, 0 failed**
  - includes token rejection, probe alert creation/idempotency, monitor-endpoint-failure
    recording, provider-not-configured honesty, healthy/capacity/degraded classification,
    immediate alert + recovery, and customer recurring planning-capacity propagation with
    staffing-pending transition.
- `npm run check` - **0 errors** (11 pre-existing hints in `src/scripts/admin.ts`).
- `npm run build` - **41 pages**, integrity gate and estimator configuration validation passed.
- `npm run validate` - **2,713 internal links across 41 pages**, SEO, homepage copy, marketing/QR,
  GTM artifacts and checklist-leak checks passed.

No live email, charge, refund, booking, hold, calendar write, migration or customer mutation was
performed. The local tests used an in-memory database and an unconfigured email provider.

## Deployment status and owner action

The patch is **local and not deployed**. Production remains at application code `af9e6fb` until the
owner authorizes a push. Therefore:

- production still lacks the scheduled probe;
- production still uses the old recurring-plan scheduling behavior;
- the controlled alert test has **not** been sent.

After deployment authorization:

1. Ensure `.github/workflows/booking-health.yml` is present on the repository default branch
   (`main`); GitHub does not schedule a workflow that exists only on a non-default branch.
2. Confirm `OPS_ALERT_URL` and `OPS_ALERT_TOKEN` remain configured for repository workflows.
3. Run `.github/workflows/booking-health.yml` manually with `test_notification: true`.
4. Confirm the workflow reports at least one provider-accepted recipient.
5. Ask the owner to acknowledge inbox receipt; provider acceptance alone is not delivery proof.
6. Run one normal probe and confirm a `healthy` or `capacity_full` result with no false outage
   alert.
7. In a controlled test, verify that a customer-originated recurring plan generates future
   staffing-pending occurrences rather than silently failing.

## Residual risks

- Real staffing remains one bookable anchor. Planning capacity is a customer-booking safety net,
  not proof of delivery capacity.
- The two-hour probe cadence is deliberate cost control; it is not instantaneous detection.
- Alert delivery still depends on Resend and Cloudflare configuration.
- A planning appointment requires a real cleaner assignment before service; the staffing-pending
  queue remains operationally important.
- No live production verification of the new code exists yet.
