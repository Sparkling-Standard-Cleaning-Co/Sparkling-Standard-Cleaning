# Adversarial reliability, performance and recruitment automation - 2026-11-30/12-01

## Scope and method

This review treated the platform as an adversary would: real browsers, independent sessions,
repeated availability calls, provider failures, rapid interaction and recruitment email delivery.
Production was used only for read-only availability and page-speed checks. All financial,
booking, customer-record and provider-failure experiments used isolated fixtures and the existing
test suite. No customer booking, charge, refund, customer email or provider test message was sent.

Repo baseline: `a667ed5`; application changes in this assignment: `a4f15a4`.

## Environment and browsers

- Node test runner with in-memory D1 and simulated providers.
- Chromium, Microsoft Edge, Firefox and WebKit (Playwright 1.63) against the live public estimator.
- Desktop 1440x1000 and mobile 390x844 page measurements.
- Production read-only month endpoints at 10 and 25 concurrent requests.
- GitHub CI with the full unit/browser suites.

## Existing testing weaknesses found

1. **Browser tests overwhelmingly mock availability.** Ten browser test files intercept
   `/api/availability*`; several return `days: []` or a fixed successful slot set. They validate UI
   state, not the real month engine, holds, rate limits or provider latency.
2. **High unit count is not integration proof.** Pure calculation and in-memory tests cannot detect
   Cloudflare Pages resource ceilings, edge 504s, Google latency or schedule reliability.
3. **Ideal sequencing and fresh sessions dominated.** Multi-tab, returning, private, concurrent and
   interrupted-session behavior was largely untested.
4. **No deployment-runtime performance test.** The month endpoint's repeated per-day work was
   invisible to CI until the P0 incident.
5. **Existing careers test asserted only that an application was stored.** It did not assert that
   the acknowledgment used approved wording, was branded, was recorded on failure or could be
   retried.
6. **Monitoring was tested as logic, not as an end-to-end scheduler.** The GitHub schedule missed
   its expected interval before the incident.
7. **A known admin browser test is flaky.** `admin-usability-corrections.test.mjs` intermittently
   reads an empty jobs heading (expected `/Today's jobs/`) in CI. It failed more than once and is
   recorded below, not hidden by repeated reruns.

## Confirmed findings and corrections

| Scenario | Expected behavior | Actual before correction | Correction | Final result | Evidence |
| --- | --- | --- | --- | --- | --- |
| Monthly availability under repeated/concurrent use | Return 200 and stable December days | `/api/availability-month` returned 503/504; one Pages invocation exceeded resources; UI showed generic outage | Range roster/time-off/hold loading, cached formatters, month cache/single-flight, one UI retry, monthly health probe | 25 read-only concurrent requests all returned 200; Chromium/Edge/Firefox/WebKit selected Dec 2 at 7:00 AM | P0 incident report; 25-concurrency run |
| Applicant acknowledgment wording/branding | Exact owner subject/body, branded email | Plain-text generic message with reference subject | Dedicated branded template with exact approved copy and generic-name fallback | Unit tests assert exact subject, greeting, copy and no unresolved placeholder | `tests/careers.test.ts` |
| Acknowledgment delivery failure | Application remains saved; delivery recorded and retryable | Failure was not recorded; no retry path; applicant timestamp only set on success | `notification_delivery_events` status for sent/failed/suppressed; owner retry action and UI button | Simulated 422 retains application, records failure, retry succeeds; second retry 409 | `tests/careers.test.ts` |
| Multiple hiring recipients | Do not serialize 15s email waits | Applicant then each hiring recipient awaited sequentially | Applicant and hiring recipients sent in parallel; settings read failure falls back safely | Application response remains bounded; all delivery outcomes recorded | source review; tests |
| Direct-email applications/resumes | Acknowledge legitimate applications sent to hiring@ | No inbound mailbox processing exists | Not implemented; requires owner-approved credentials/MX or Gmail API integration | Unresolved owner dependency | investigation |
| Availability throttling | Distributed rate limit should bound abuse | In-memory 12/min limit allowed 25 concurrent production requests (no 429) because isolates do not share the map | D1-backed shared limits: 120/min day, 60/min month, 300s block; fail-open on DB failure | Implemented; local tests pass | 	ests/public-rate-limit.test.ts |
| Duplicate application race | One durable application per duplicate window | Check-then-insert is not atomic; no unique constraint prevents two simultaneous inserts | Migration 0071 adds a daily submission fingerprint unique index; insert race returns 409 | Implemented and tested locally; migration applied with verified backup | 	ests/careers.test.ts, migration 0071 |

## Recruitment acknowledgment status

- Website application: implemented. The acknowledgment is sent after the application row is saved,
  uses the exact approved subject and copy, a branded HTML shell, the configured careers reply-to,
  and a plain-text fallback.
- Application with resume: same path; resume remains private in R2 and is not attached to the
  acknowledgment.
- Applicant name: first name personalization; `Hi there,` when unavailable.
- Owner/recruiter notification: existing hiring routing preserved and recorded.
- Delivery failure: application stays saved, failure is recorded, and an owner can use the
  Applicant detail button to send the approved acknowledgment once.
- Duplicate submissions: existing one-day duplicate check remains; simultaneous-request atomicity is
  not proven without a database constraint.
- Direct email to `hiring@sparkling-standard.com`: **not implemented.** No inbound Email API,
  webhook, Gmail API integration or mailbox worker exists. Automating it requires one of:
  1. Google Workspace Gmail API with an OAuth client/refresh token (ideally domain-wide delegated
     service account), Cloudflare secrets and a new worker/poller; or
  2. an inbound email provider with MX/routing changes and attachment processing; or
  3. Cloudflare Email Routing plus a Worker, which would alter the existing Google Workspace MX.
  Owner approval, credentials and provider selection are required before implementation.

## Performance measurements

| Measurement | Result | Target | Assessment |
| --- | --- | --- | --- |
| Month endpoint, 120-minute, cold | 4.0-4.3 s | <2 s preferred | Above target; dominated by external Google calls/cold isolate |
| Month endpoint, 120-minute, warm | 2.4-2.9 s | <2 s preferred | Close but above target |
| Month endpoint, 480-minute | 2.3-2.5 s | <2 s preferred | Close but above target |
| 10 concurrent month requests | All 200, wall 3.98 s | No failures | Passed |
| 25 concurrent month requests | All 200, wall 5.19 s, p95 5.09 s | No failures | Passed; highest tested |
| Health monthly probe | 2.38 s, 31 public days | Healthy | Passed |
| Home LCP, cold/warm | 2.1 s / 0.73 s | <=2.5 s | Passed |
| Home mobile LCP | 0.69 s | <=2.5 s | Passed |
| Residential estimator LCP | 0.76 s desktop / 1.12 s mobile | <=2.5 s | Passed |

The availability target is not consistently met for cold month requests. The remaining cost is
primarily provider latency and cold execution, not repeated database work. No speculative caching of
customer-specific commitments was introduced.

## Unverified scenarios and remaining risks

- 50 and 100 concurrent isolated customers were not run; 25 is the highest tested level.
- No sustained endurance run or large synthetic customer/appointment database was created.
- No live Stripe test-mode payment/refund or webhook replay was run.
- No direct-email inbound automation exists; see requirements above.
- No WebKit mobile touch test; WebKit desktop flow passed.
- The admin client remains a large module; large-scale administrative performance is not measured.
- The admin browser flake remains a test-suite reliability issue.
- No P0 security, financial or scheduling invariant failure was found in the executed suites.

## Follow-up correction (2026-12-01)

Shared D1 availability limits and atomic employment-application fingerprinting are now implemented.
The contact-precedence defect and owner booking restrictions are recorded separately in
docs/verification/2026-12-01-CUSTOMER-CONTACT-INTEGRITY.md.

## Owner approvals / credentials required

1. Select and approve an inbound-email route for `hiring@sparkling-standard.com` before direct-email
   acknowledgments can be implemented.
2. Direct-email automation remains blocked until an owner-approved inbound route exists.
3. Approve any separate P2/P3 usability or performance enhancements after reviewing this report.