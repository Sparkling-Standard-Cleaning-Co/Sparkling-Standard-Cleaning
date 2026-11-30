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

## Deployment status and production verification

The patch is deployed. Application code **`6831c39`** is live on `main` and `production-safe`
(identical). Cloudflare Pages production deployment:

- deployment **`848a6062-b204-4f8a-8139-d029dae51b50`**
- branch `main`, source commit `6831c39`
- deployment URL `https://848a6062.sparkling-standard-cleaning.pages.dev`
- `production-safe` also built preview deployment `847fac9b-6eef-42ae-b861-84923d835397`

CI:

- `production-safe` validate run **`46353533641`**: success
- `main` validate run **`46353543485`**: success
- unit **1,236** (1,235 pass, 1 pre-existing skip); browser **294/294**
- `astro check` 0 errors; build 41 pages; static validation 2,713 links; smoke, testimonial
  and no-fabrication checks passed.

Live production evidence:

- unauthenticated `POST /api/internal/booking-health` returns **401 unauthorized**, confirming the
  new protected endpoint is deployed;
- `/api/booking-status?probe=1` reports calendar connected, `realAnchorCrews: 1`,
  `planningCrews: 2`, **31 slots** on the probe date, `planningCapacityUsed: true`, and
  `eventReadOk: true`;
- workflow `Booking availability health` is active on `main`;
- initial authenticated probe run **`46354595399`** succeeded with `outcome: healthy`,
  41 total slots and 16 public slots;
- the one authorized test run **`46354642499`** reported **sent: 2, failed: 0, suppressed: 0**
  for departments `admin` and `owner`;
- the persisted probe guard records `last_status: healthy` at `2026-11-30T04:39:14.907Z`;
- the test guard records `sent: 2` at `2026-11-30T04:39:36.294Z`;
- `notification_delivery_events` records both admin and owner deliveries as `sent` through
  Resend with no error;
- production D1 currently has 2 recurring plans, **0 customer-originated plans**, 4 upcoming
  occurrences, 0 staffing-pending appointments, 0 unassigned future appointments, one real
  anchor and 0 active booking-availability alerts. No live recurring record was created merely
  to test the correction.

Owner action:

1. Confirm the test message arrived in the owner and admin inboxes and acknowledge receipt;
   provider acceptance is not proof of inbox delivery.
2. Add real bookable staff and clear planning/staffing-pending reservations before service.
3. Use the new two-hour workflow as a monitoring signal, not as a substitute for real staffing.

## Scope and safety confirmation

- No database migration was added or applied.
- No live customer booking, hold, charge, refund, review request, customer email or calendar
  write was created by verification.
- The single authorized test message went only to the admin and owner department inboxes.
- No authentication token, private origin, customer address or calendar detail is exposed by the
  new endpoint or workflow logs.
- Recurring planning behavior is verified by the focused automated test against a production-
  shaped database; production had no customer-originated plan to exercise without creating a
  business record.
- Staffing-pending actionability is preserved in the existing admin assignment flow and is
  covered by `tests/booking-staffing.test.ts`; production currently has no pending staffing
  record to click.
- Failure and recovery recording is covered by the focused monitor tests. No failure was
  induced against production because that would send an additional owner alert beyond the single
  authorized test.
## Residual risks

- Real staffing remains one bookable anchor. Planning capacity is a customer-booking safety net,
  not proof of delivery capacity.
- The two-hour probe cadence is deliberate cost control; it is not instantaneous detection.
- Alert delivery still depends on Resend and Cloudflare configuration.
- A planning appointment requires a real cleaner assignment before service; the staffing-pending
  queue remains operationally important.
- If the health endpoint itself is completely unreachable, the fallback incident endpoint is also
  unreachable; the failed GitHub workflow is then the independent signal, and the next two-hour
  probe retries.
