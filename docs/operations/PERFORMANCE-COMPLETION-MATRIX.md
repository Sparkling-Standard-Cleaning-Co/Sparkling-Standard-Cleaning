# Performance and completion matrix - 2026-12-01

This is the consolidated status of the original adversarial/performance assignment. Measurements are
isolated or synthetic; they are not production high-concurrency tests.

## Measured results

| Probe | Result | Scope |
| --- | --- | --- |
| Availability, 50 concurrent isolated requests | 50/50 HTTP 200; p95 40.79 ms; wall 87.13 ms | In-memory D1, synthetic Google/MapMap providers |
| Availability, 100 concurrent isolated requests | 100/100 HTTP 200; p95 34.97 ms; wall 35.28 ms | Same isolated harness |
| Randomized availability, 200 requests (5 durations, 60-day spread) | 200/200 HTTP 200; p95 0.81 ms | Isolated engine/provider stubs |
| Provider route outage, 20 requests | 20/20 graceful HTTP 200; no slot claimed available | Isolated harness; booking store intentionally absent |
| Admin overview, 50 jobs / 1 year | median 2.88 ms; p95 35.53 ms | Synthetic in-memory D1 |
| Admin overview, 150 jobs / 1 year | median 2.53 ms; p95 2.91 ms | Synthetic in-memory D1 |
| Admin overview, 300 jobs / 1 year | median 2.27 ms; p95 2.75 ms | Synthetic in-memory D1 |
| Admin overview, 600 jobs / 3 years | median 2.47 ms; p95 3.00 ms | Synthetic in-memory D1 |
| Admin overview, 1,500 jobs / 5 years | median 2.34 ms; p95 2.81 ms | Synthetic in-memory D1 |
| Admin requests view, 1,500 jobs / 5 years | 2.03 ms | Synthetic in-memory D1 |
| Production monthly availability baseline (prior measurement) | 4.0-4.3 s cold; 2.4-2.9 s warm | Live read-only, before the latest changes |

The admin overview remained flat from 50 to 1,500 jobs in the synthetic dataset. The measured
bottleneck is the month endpoint's provider/cold-isolate latency, not the overview query.

## Operating-cost model

Each public availability request now performs two durable D1 operations for the shared fixed-window
limiter (insert-if-missing and atomic update). The 15-second month cache avoids repeating the range
engine for ordinary multi-tab use. At 1,000 monthly-request visits with 10 calendar calls each, the
limiter adds roughly 20,000 D1 operations; at 10,000 visits, roughly 200,000. Exact billing depends
on the current Cloudflare D1 plan and is not invented here. No paid service was added.

## Completion matrix

| Requirement | Status | Evidence / limitation |
| --- | --- | --- |
| Shared email / conflicting identifier identity | Implemented and tested | Exact email/phone intersection, ambiguity separation, name-conflict rejection |
| Atomic primary-contact claims | Implemented and tested | Migration 0073 claim table; concurrent test |
| Manual-approval review queue | Implemented and tested | Deduplicated per restriction/day, admin status/audit |
| Restriction branch/override isolation | Implemented and tested | Override is tied to its restriction; branch tests |
| Owner demonstration mode | Implemented | Server session, one-time exchange, isolated simulated lead/hold/checkout, simulated signing/payment pages, banner/exit |
| Demonstration financial/signing/message safeguards | Implemented | Demo APIs return before persistence/providers; no real Stripe, email, calendar, document execution or payroll |
| Synthetic reconciliation preview | Prepared, no mutation | `docs/audit/2026-12-01-SYNTHETIC-RECONCILIATION-PREVIEW.md` |
| Multiple-primary preview | Prepared, no mutation | Same preview; admin selection required |
| Exposed signing session | Verified inaccessible | 0 active pending/partial links; all 9 signed; no token in analytics/log review |
| Isolated 50/100 concurrency | Completed | 50/50 and 100/100 HTTP 200 |
| Sustained endurance | Partial | 200 randomized requests, not a multi-hour soak |
| Randomized workflow testing | Partial | Availability randomized; full wizard/checkout random workflow not run |
| Comprehensive provider fault injection | Partial | Route outage probe; broader Google/Stripe/Resend fault matrix remains |
| Administrative performance profiling | Completed for overview/requests; partial for every admin workflow | Synthetic 50-1,500 jobs, 1-5 years |
| Synthetic 1/3/5-year datasets | Completed for admin overview/requests | 600/3y and 1,500/5y |
| Database query optimization | Baseline measured; no regression found in overview | Further month endpoint optimization remains |
| Administrative workflow efficiency | Partial | Restrictions review queue and demo action added; full workflow audit remains |
| Monthly availability optimization | Partial | Existing cache/range work retained; no new month-endpoint change in this increment |
| Infrastructure scalability/cost projections | Operation-count model documented | Exact vendor pricing not asserted |
| Transactional communications audit | Existing tests retained; no new live send | Full communications matrix remains |
| Permanent adversarial regression coverage | Expanded | Identity, restrictions, demo, primary claims, portal/payment ambiguity |
| Consolidated completion matrix | This document | — |

## Remaining work

- Multi-hour endurance soak and full randomized browser workflow.
- Full provider fault matrix (Google Calendar, routes, Stripe, Resend, Turnstile, D1).
- Month endpoint cold-latency work and distributed cache evaluation.
- Admin profiling for calendar, documents, payroll, finance and search at 1,500+ jobs.
- Owner approval of synthetic record classification and multiple-primary selections.
- Direct-email recruitment configuration remains a separate owner/provider decision.
