# Monthly booking availability incident - 2026-11-30

## Summary

The owner reported that the December residential calendar appeared completely unavailable at
approximately **2026-11-30 16:27 America/Chicago (22:27 UTC)**, immediately after an Edge checkout
demonstration and while starting a Firefox promotional recording. The page displayed the recoverable
"Live availability could not be loaded right now" state and the Retry availability button.

The incident was **not caused by a booking hold**. It was a real server/edge failure while serving
`/api/availability-month`: the monthly endpoint exceeded the Pages resource/wall-time envelope after
performing repeated per-day roster, time-off and R2 hold work, and Cloudflare returned 503/504
responses. A broad set of static assets and other endpoints also returned 504 in the same minutes,
so a simultaneous Cloudflare edge/deployment component cannot be excluded; the exact edge trigger
is not fully proven.

The booking code has been corrected to make the monthly request materially cheaper, cached and
single-flight within an isolate, and the customer UI now retries one transient gateway/network
failure automatically. The proactive health probe now exercises the monthly path as well as the
single-day path.

## Evidence timeline (UTC)

All times are from Cloudflare HTTP analytics and Pages Functions analytics, which were inspected
read-only through the Cloudflare API. No production data was modified to collect this evidence.

| Time | Observed |
| --- | --- |
| 22:20 | `/api/availability-month`: 4 × 200, 3 × 504, 2 × 499; static assets and other APIs also show 504s. |
| 22:25 | `/api/availability-month`: 4 × 200, 5 × 504, 4 × 499, 2 × 503. One Pages Function invocation ends `exceededResources` with 4 subrequests and about 16.8 s wall time; two end `clientDisconnected` with about 21.9 s wall time. |
| 22:25 | `/estimate/residential/`, pricing, checkout, availability, map config, photo upload and multiple static files also show 504s. This is broader than the monthly endpoint. |
| 23:05 / 23:12 | During controlled verification, broad 504s repeated only during/around rapid Pages deployments. After the final direct deployment settled, the same page loads produced no 504/499 on the tested sessions. |
| 23:31 | Final live Chromium and Firefox sequential and concurrent sessions each showed 30 enabled December days, selected Dec 2 at 7:00 AM, and reported no page errors or month recovery message. |

The owner's browser did receive a server-side failure; this was not a browser rendering defect.

## Holds and checkout evidence

- The R2 hold listing contains no hold created after **2026-11-26**. The latest holds are expired or
  belong to older dates.
- Production D1 `checkout_sessions` has no record created after 2026-11-26.
- Production D1 `booking_requests` has no record created after 2026-11-26.
- No customer-originated recurring plan exception, active staffing-pending record or active
  availability alert was present at the start of this investigation.

**Conclusion:** the Edge session did not create a booking hold. A hold did not cause or contribute
to the Firefox December failure. A single abandoned checkout cannot explain an entire-month outage.

## Rate limiting and provider evidence

- No HTTP 429 was observed around 22:20-22:25 on `/api/availability-month`; rate limiting was not
  the failure mode.
- Google Calendar event/status requests returned 200 around the incident.
- The monthly endpoint returned 503/504 and one Pages invocation exceeded resources, so the failure
  was server execution/resource related, not a provider quota rejection.
- The broad 504s on static assets and unrelated APIs are not explained by the booking code alone and
  are recorded as a simultaneous edge/deployment condition or an unresolved Cloudflare-side
  component.

## Why previous monitoring did not detect it

1. The scheduled health workflow last completed at **19:01 UTC**, more than three hours before the
   incident. GitHub's scheduled execution did not deliver the expected 21:17/22:17 cadence. The
   workflow itself was healthy when it ran.
2. The existing probe called `availabilityForDate` for one 120-minute fixed-point day. It did not
   exercise `/api/availability-month` or the 31-day/8-hour customer path.
3. Customer-failure monitoring only alerts after multiple sustained systemic failures. A small
   number of gateway failures, or failures that never reached the function, did not cross the
   threshold.
4. The month endpoint's own catch cannot record a failure when the Pages runtime terminates before
   the handler returns.

## Corrections implemented

- **Range roster loading:** one roster read and one time-off read for the whole month instead of
  repeating owner-link/roster/time-off work for every day.
- **Range hold loading:** one object-store list per month instead of one list per day.
- **Shared time formatting:** cached `Intl.DateTimeFormat` instances instead of constructing
  thousands of formatters while labelling month slots.
- **Removed a duplicate calendar-status call** from the range path; the event-range read already
  proves the calendar connection.
- **Monthly response cache and single-flight:** successful monthly results are held for 15 seconds
  per isolate and concurrent identical requests share one computation.
- **Benign closed/full days** are now reported as known (`fully_booked`, `day_closed`, etc.) rather
  than as an unverifiable calendar.
- **Automatic one-time UI retry** for HTTP 5xx/network month failures, with the customer's answers
  and selected address preserved. HTTP 429 is not retried and now has a specific preserved-input
  message.
- **Monthly readiness probe:** the protected health endpoint now checks a 31-day range as well as the
  single day and alerts if the monthly path is degraded or takes longer than 8 seconds.
- **Endpoint-failure reporting** from the prior release remains in place for authentication,
  timeout, non-JSON and unexpected responses.

The owner-authorized two-crew planning capacity, staffing-pending behavior, recurring planning
propagation, legitimate holds, concurrency locks and payment controls are preserved.

## Verification

### Automated

- Focused booking, hold, resource, health, recurring and retry tests passed locally.
- New browser regression test: `tests/browser/booking-month-retry.test.mjs` proves one transient
  504 is retried automatically and the preserved page reaches a ready calendar.
- Full CI for `39d064a`: unit **1,238** (1,237 pass, 1 pre-existing skip), browser **295/295**, validation and build passed; runs `46536221962` and `46536228338` are green.

### Live production

- Month endpoint for December returned HTTP 200 for 120/480-minute requests; no 503/504 from the
  tested customer path after the final deployment settled.
- Chromium and Firefox each completed the residential address/calendar flow and selected
  **December 2, 2026 at 7:00 AM**; both showed **30 enabled December days** and no recovery message.
- Sequential Chromium → Firefox and concurrent Chromium + Firefox sessions both succeeded.
- Month and individual-day availability agreed: December 2 returned 7 morning + 9 afternoon slots
  in both views (16 total).
- The protected health probe returned `healthy` for the single day and the 31-day month; the
  monthly probe reported 31 public days and 1,271 slots in about 4.3 seconds.
- Production now has 0 active booking-availability alerts after recovery.

## Deployment

- Application commit: **`39d064a`** on `main` and `production-safe` (identical).
- Final CI: unit **1,238** (1,237 pass, 1 pre-existing skip), browser **295/295**; runs
  **`46536221962`** and **`46536228338`** green.
- Cloudflare Pages production deployment: **`437463ad-5aef-443f-b40e-578f95263d4b`**, branch
  `main`, source `39d064a`.
- The GitHub-connected Cloudflare build reached the deploy stage but failed with a Pages platform
  error; the same locally built `dist/` was uploaded with Wrangler to restore production. The
  `production-safe` preview upload also encountered a Cloudflare internal error and remains a
  platform-side follow-up, not an application failure.
- No migration, customer booking, charge, refund, customer email or calendar write was created.

## Remaining risks and owner actions

- **Cloudflare edge reliability:** the broad 504 pattern on static assets, APIs and documents is
  not fully explained by application code. Monitor for recurrence; if it repeats outside a
  deployment window, escalate to Cloudflare support with the timestamp and paths above.
- **GitHub schedule reliability:** scheduled health execution missed its expected interval. The
  workflow remains active; an external dead-man scheduler is recommended before relying on the
  two-hour cadence as the only independent monitor.
- **Real staffing:** one bookable anchor remains; planning capacity is not delivery capacity.
- **Alert acknowledgement:** the previously sent controlled admin/owner test notification still
  needs owner inbox acknowledgement.
- **Customer impact:** no recorded customer booking/checkout attempt occurred in the incident
  window; the owner's demonstration was the confirmed affected session. The inability to prove
  whether an unrecorded prospect attempted during the window remains an evidence limitation.
