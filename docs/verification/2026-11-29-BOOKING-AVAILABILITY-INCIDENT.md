# P0 booking-availability incident - 2026-11-29

## Release identity

- Baseline before this incident: `510af6b` on `main` and `production-safe` (SEO release).
- Incident fix: `c874fde` (booking availability planning capacity, recovery handling and monitoring).
- Test-fixture maintenance: `81dced2` (current-week admin browser fixtures).
- Both branches synchronized to the incident fix; CI and live verification are recorded below.

## Root cause

**Confirmed code path:** public residential capacity was derived solely from the
active/bookable roster anchor resources. Production diagnostics on 2026-11-29 showed only
`team_hayli` active and bookable; there was no second bookable anchor. When the roster read
produces no anchor (or a job needs a second crew and no anchor is available), the scheduler
returns `crew_unavailable`. The month endpoint returned `enabled:false`, and the browser
collapsed that into an "availability could not be loaded" retry state rather than a distinct
temporary-failure path.

**Exact trigger:** not persisted. The incident occurred before any availability-failure
monitoring existed, and there was no booking request or checkout record after 2026-11-26. The
live API now returns live slots, so the failure was not a permanent calendar outage. The
structural cause is confirmed: a single-resource dependency could remove all customer capacity,
and the frontend did not clearly separate a retrieval failure from genuine unavailability.
The fix addresses that structural cause and records the category/timestamps if it recurs.

## Historical trigger classification (2026-11-30)

The incident is classified as a **confirmed structural capacity defect exposed by an unproven
transient trigger**, not as a proven Google Calendar outage or a proven customer-abandonment
event.

- **Confirmed:** customer capacity depended solely on active/bookable roster anchors. Production
  had exactly one real anchor. A zero-anchor roster or a transient roster/read failure therefore
  removed every customer slot and produced the `crew_unavailable` path.
- **Not proven:** the precise trigger. There was no availability-failure log before the monitoring
  release, no persisted provider error, and no booking request or checkout session after
  2026-11-26. A later live request returned slots, so a permanent calendar disconnect is excluded.
- **Not proven either way:** whether a prospect attempted a reservation and abandoned it. The
  absence of a recorded failed attempt is not evidence that no prospect encountered the outage.
  The report should say "no attempt was recorded", never "nobody tried."
- **Corrective interpretation:** the repair addresses the structural defect and now records the
  exact category, branch and timestamps if the condition recurs. Future incidents can be
  classified from evidence rather than inference.

## Evidence

- Production diagnostic run `46317334992` (read-only): only one active/bookable team resource
  (`team_hayli`, active, bookable, lead, solo); no second resource. 53 total booking requests,
  0 pending, 0 confirmed; 27 checkout sessions; 3 failed checkouts; no booking request on
  2026-11-29. No operational booking-availability alert existed.
- Before the fix, live `/api/availability-month` worked for a normal request, confirming the
  calendar itself was not permanently disconnected. The incident was consistent with the
  zero-roster-capacity path or a transient provider/read failure.
- No recent booking-code change or reverted correction was found. The last booking changes were
  the 2026-11-26 recovery work; the SEO/careers releases did not touch booking code. The
  single-resource dependency was latent, not introduced by the SEO release.
- No failed reservation attempt was recorded on 2026-11-29. No live booking, charge, hold or
  customer email was created by this incident verification.

## Corrections implemented

1. **Minimum planning capacity:** `bookingConfig.minimumPlanningCrews = 2`.
   `withPlanningCapacity()` adds non-personnel `planning-crew-*` anchors only when the real
   active/bookable anchor count is below two. It never adds planning crews on top of two real
   anchors, and it never writes an employee record.
2. **Scoped planning capacity:** the incident release applied planning capacity to public
   availability, booking holds and paid-confirmation revalidation. Owner-created manual bookings
   and owner-created recurring plans keep real-roster rules, so an administrator is not shown a
   synthetic crew as if it were an assigned employee. The 2026-11-30 local follow-up additionally
   carries that policy into customer-originated recurring occurrence generation and marks those
   occurrences staffing-pending; that follow-up is not in production yet.
3. **Staffing-pending lifecycle:** a planning slot is flagged; the hold records
   `planningPending` and `staffingPending`; paid confirmation creates a staffing-pending
   appointment and a calendar event without inventing an employee. The appointment remains
   pending until real cleaners are assigned. Planning holds reserve only their own planning
   crew, so two planning crews can hold the same time; the older conservative rule remains for
   real staffing-pending holds.
4. **Failure handling:** availability endpoints catch internal errors, record the failure
   category, and return a recoverable `availability_unavailable` response instead of silently
   presenting an empty/fully-booked month. The month UI now shows a clear recovery message,
   keeps the address and entered answers, and allows a preferred date/time request while live
   times are unavailable. Retry genuinely re-fetches; no fake slots or payment are offered.
5. **Monitoring:** `src/lib/booking/availability-monitor.ts` writes one
   `operational_alerts` row per branch (no schema change), counts sustained failures in a
   15-minute window, alerts admin/owner through the existing
   `critical_operational_failure` routing after the configured threshold (3), deduplicates
   repeatedly for 30 minutes, and resolves/sends a recovery notice after a successful
   availability response. The admin overview now displays the alert with branch, category,
   first/last seen, count, active state and recommended action.
6. **Readiness:** `/api/booking-status?probe=1` now reports real bookable resources, real
   anchor crews, minimum planning crews and an actual availability probe with two-crew planning
   (8 person-hours) rather than only an HTTP/calendar connection check.
7. **Test fixtures:** admin browser tests now derive their calendar fixtures from the current
   Central-time week, so they cannot expire when a fixed November date leaves the seven-day
   window.

## Verification

Local targeted verification (no broad suite rerun):

- Booking/API/checkout/payment focused tests: **142 passed, 0 failed**.
- Availability monitor tests: **3 passed, 0 failed**.
- Availability resources/holds/staffing tests: **42 passed, 0 failed**.
- Estimate UX browser tests (including month-outage recovery): **17 passed, 0 failed**.
- Admin calendar/operations/usability browser tests: **9 passed, 0 failed** after the
  week-relative fixture correction.
- `npm run check`: 0 errors; `npm run build`: 41 pages; `npm run validate`: 2,713 links,
  37 unique titles; source-integrity gate passed.

Live production verification after `c874fde`:

- `/api/booking-status?probe=1`: calendar connected; `realBookableResources: 1`,
  `realAnchorCrews: 1`, `minimumPlanningCrews: 2`, `planningCrews: 2`; probe date
  `2026-12-01` returned **31 slots**, `planningCapacityUsed: true`.
- `/api/availability-month` for `2026-11-30` to `2026-12-31`: **31 available December days**,
  with morning and afternoon availability on every available day.
- `/api/availability` for `2026-12-03` with 8 labor hours: **16 slots**, first start 7:00 AM.
- Live Playwright customer flow: address confirmed, December 2026 showed **31 available days**;
  Tue Dec 1 was selected and **7:00 AM** was accepted with status "Preferred start saved."
  The test did not submit a booking or create a customer record.

## CI and deployment identity

- CI for `b8f194e`: main run `46331373439` success; production-safe run `46331370239`
  success.
- `c874fde` contains the incident code; `81dced2` and `b8f194e` are test-only
  fixture/robustness corrections and do not change runtime behavior.
- Live production behavior was verified after `c874fde`: the readiness probe reported one real
  anchor crew plus planning capacity, the month API returned 31 available December days, and a
  live browser customer selected December 1 at 7:00 AM without submitting a booking.
- The Cloudflare Pages deployment ID was not retrieved; live endpoint and browser behavior were
  verified instead. No migration was applied.

## Residual risks and owner actions

- **Real staffing remains one bookable anchor (Hayli).** Planning capacity protects customer
  booking, but the owner/dispatch must assign real cleaners before service. Planning reservations
  are staffing-pending and surface in the existing administrative workflow.
- **Alert delivery:** the monitor uses the existing Resend-backed
  `critical_operational_failure` routing and the admin overview. The live alert email was not
  sent during verification to avoid an unsolicited notification. A follow-up token-protected
  scheduled probe and one controlled test action were implemented locally on 2026-11-30; the
  test remains pending deployment and owner acknowledgement. Evidence:
  `docs/verification/2026-11-30-BOOKING-RELIABILITY-HARDENING.md`.
- **Recurring propagation:** a customer-originated recurring plan initially created with planning
  capacity is corrected locally to carry that policy into future occurrence generation and remain
  staffing-pending; production does not have that follow-up until it is deployed.
- **External calendar availability** can still be temporarily interrupted. The new behavior
  records the failure category, shows a recoverable preferred-time path, and alerts after the
  configured threshold instead of silently presenting an empty month.
- No checkout, payment, pricing, gift, promotion, agreement, customer, employee, payroll,
  authentication or database schema was modified by this incident fix.
