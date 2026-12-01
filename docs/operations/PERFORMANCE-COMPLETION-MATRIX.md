# Performance and completion matrix - corrected 2026-12-01

## Methodology correction

The earlier benchmark incorrectly treated monthly volume as a total appointment count. The corrected
harness generates **monthly jobs × 12 × years appointments**:

| Scenario | Appointments | Customers | Properties | Employees |
| --- | --- | --- | --- | --- |
| 50/month × 12 months | 600 | 40 | 80 | 6 |
| 150/month × 12 months | 1,800 | 120 | 240 | 6 |
| 300/month × 12 months | 3,600 | 240 | 480 | 8 |
| 600/month × 36 months | 21,600 | 480 | 960 | 15 |
| 1,500/month × 60 months | 90,000 | 600 | 1,200 | 30 |

The isolated harness also creates recurring plans, leads, booking requests, completed/cancelled/upcoming
appointments, crews, invoices, payments, signing requests, notification events and timekeeping
intervals. All data is local SQLite. Providers are mocked; no production or paid external request is
made.

Verification at this record: unit **1,279 tests (1,278 pass, 1 pre-existing skip)**, browser **297/297**, stro check 0 errors, 45 pages, 2,717 links. Migration 75 is applied after a verified export.\n\n## Administrative API measurements (isolated, in-process)

| Scenario | Appointments | DB bytes | Overview | Requests | Finance | Payroll | Documents | Reports |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 50/mo, 1y | 600 | 2.89 MB | 5.70 ms | 2.77 ms | 2.27 ms | 0.88 ms | 1.42 ms | 1.85 ms |
| 150/mo, 1y | 1,800 | 4.36 MB | 6.27 ms | 3.10 ms | 2.88 ms | 0.75 ms | 3.17 ms | 2.07 ms |
| 300/mo, 1y | 3,600 | 6.46 MB | 7.17 ms | 4.00 ms | 4.46 ms | 0.58 ms | 3.42 ms | 3.00 ms |
| 600/mo, 3y | 21,600 | 27.30 MB | 26.85 ms | 7.21 ms | 23.89 ms | 0.57 ms | 6.07 ms | 16.02 ms |
| 1,500/mo, 5y | 90,000 | 107.38 MB | 110.23 ms | 13.45 ms | 80.68 ms | 0.63 ms | 13.57 ms | 69.33 ms |

Other 90,000-appointment results: customers list 1.59 ms / 7,114 bytes; customer detail 3.07 ms /
51,751 bytes; employees 1.37 ms / 42,102 bytes; timekeeping 7.52 ms / 33,107 bytes; leads 6.55 ms /
15,765 bytes; communications 0.78 ms / 12,064 bytes; requests 13.45 ms / 280,131 bytes.

**Measured optimization:** the initial corrected run took **39,174.80 ms** on the requests view at
90,000 appointments. The missing `appointments(booking_request_id)` index caused a large join scan.
Migration 0075 adds it (plus appointment-resource, calendar-link, recurring-occurrence and request
range indexes); the same view then took **15.20 ms**. This is an in-process SQLite result, not a
Cloudflare runtime claim.

Payroll requires an existing period id; the benchmark creates one and measures the period view at
0.63 ms on the 90,000-appointment dataset.

## Monthly/day availability (isolated, real handlers, D1 binding)

The harness calls the actual `/api/availability-month` and `/api/availability` handlers with an
in-memory D1 binding, real rate-limit table, two active crews, FakeLedger holds and mocked Google
Calendar/routing providers. It asserts enabled responses, 31 known days, exact day slot arrays,
duration changes, hold consumption, slow-provider behavior, interruption behavior and shared rate
limiting.

| Probe | Result |
| --- | --- |
| Cold month request | 194.81 ms |
| Warm month request | 1.94 ms |
| 50 concurrent month customers | 50/50 HTTP 200; p95 35.01 ms; 31 known days |
| 100 concurrent month customers | 100/100 HTTP 200; p95 71.44 ms; 31 known days |
| Distinct duration (180 min) | 200; 31 days |
| Day endpoint, two addresses/durations | 200/200; 16 slots each in the synthetic schedule |
| Existing staffing-pending hold | The held start disappeared from day availability |
| Slow mocked provider | 200; 127.21 ms |
| Mocked provider interruption | 200; enabled=false; reason `calendar_unavailable` |
| Shared IP rate limit | 61 requests; at least 1 HTTP 429 |
| Production provider consumption | 0 D1/R2/Google/Routes/Stripe/Resend calls |

The 73 provider calls reported by the harness are **mocked local responses**, not external calls.

## Cost model at the five scales

The report separates measurable operation counts from account-specific pricing. No provider price is
invented. At each scale, the synthetic database is 2.89 MB, 4.36 MB, 6.46 MB, 27.30 MB and 107.38 MB
respectively. Backups, R2 objects and retention multiply that base by the configured retention and
object count; those depend on the owner's actual backup plan.

Per public availability request, the shared limiter performs two D1 operations (insert-if-missing and
atomic update). Monthly availability adds one range query plus cached provider work. A 10,000-visit
month with 10 calendar calls each is approximately 200,000 limiter D1 operations before normal
application reads/writes. Calendar, routing, geocoding and Resend costs scale with actual bookings,
not synthetic records. Exact Cloudflare/Google/Resend/Stripe charges remain account-specific and must
be applied from the owner's current contracts; they are not asserted here.

## Completion matrix

| Requirement | Status | Evidence / limitation |
| --- | --- | --- |
| Correct monthly-volume synthetic datasets | Completed | 600–90,000 appointments with relationships |
| Administrative profiling: overview, requests, customers, finance, payroll, documents, communications, search, reports, timekeeping | Completed for these APIs | Isolated in-process |
| Administrative browser rendering at 90k | Partial | API payload sizes measured; full browser rendering against the synthetic DB not run |
| Actual monthly endpoint concurrency | Completed | 50/50 and 100/100 with D1, holds, crews, rate limits |
| Actual day endpoint | Completed | Two addresses/durations and hold consumption |
| Cold/warm cache behavior | Completed | 194.81 ms cold / 1.94 ms warm |
| Slow provider and interruption | Completed | Mocked |
| Sustained endurance | Partial | Progressive synthetic scales; no multi-hour soak |
| Randomized full customer workflows | Partial | Availability randomized; full browser journey randomizer not run |
| Comprehensive provider fault injection | Partial | Availability/route/checkout/email tests exist; not every provider path |
| Monthly latency optimization | Partial | Existing cache retained; cold provider latency remains |
| Monitoring redundancy assessment | Not complete | Requires owner monitoring/backup review |
| Communications completeness audit | Partial | Existing unit coverage retained; no new live sends |
| Gmail-native recruitment assessment | Not complete | Separate owner/provider assessment pending |
| Production behavior | Minimal smoke only | No production stress test |

## Remaining work

- Browser rendering profile with the 90k synthetic payload.
- Multi-hour endurance and randomized full-wizard runs.
- Full provider fault matrix and monitoring redundancy review.
- Month cold-latency work (provider latency, distributed cache evaluation).
- Gmail-native recruitment assessment and primary-contact owner selections.
