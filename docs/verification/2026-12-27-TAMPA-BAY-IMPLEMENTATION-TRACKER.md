# Tampa Bay Multi-Location Implementation Tracker — 2026-12-27

**Status:** IMPLEMENTATION AND ISOLATED VALIDATION COMPLETE — production release verification pending
**Baseline verified:** `production-safe`/`main` at `dfca90e`; production deployment `5ea7bd8c-ab68-4125-9b3a-ebb2edb4a73f`; production D1 91 migrations / 152 tables (read-only verification at session start).
**Objective:** make Sparkling Standard genuinely multi-location, add Tampa Bay operations under the confirmed owner decisions, validate isolated tests, prepare admin-configurable launch, deploy validated non-disruptive release, and produce owner guide + PDF.

## Confirmed decisions incorporated

- Same LLC/brand, same website/CRM/payment account; branch `branch_tampa` in one database.
- Coverage: Pasco, Pinellas, Hillsborough; 132/133 approved ZCTAs; editable 20-mile initial travel limit; county approval is not an address promise.
- Tampa initial default dispatch origin: Ridge Rd & US Highway 19, Port Richey, FL 34668 — internal only. Verified via production `/api/geocode` (Google): `US-19 & Ridge Rd, Port Richey, FL 34668, USA`, lat `28.2804511`, lng `-82.7172131`, county Pasco, state FL, `placeTypes:["intersection"]`, source `google`.
- Public phone/email reused `(850) 426-8479` / `customer-service@sparkling-standard.com`; hours 7:00 AM–7:00 PM local; pricing starts from Pensacola source baseline with independent branch book; management Hayli; initial active Tampa employee Hayli via existing identity (no duplicate account/employee); second employee added later by owner; GBP separate once eligible; commercial/church proposals via existing workflow.
- Manual review requests only; automatic review sending remains off. Vault/Turnstile/escrow remain deferred unless required.

## Implementation plan / progress

| Phase | Scope | Status |
| --- | --- | --- |
| 0 | Baseline verification + tracker | Complete |
| 1 | Migration `0092`: branch manager/GBP fields, structured hours/holidays/planning capacity, employee multi-branch assignments, verified personal origin/preference fields, Tampa origin seed, Hayli Tampa membership, Tampa public phone/hours/services baseline | Complete — isolated 92-migration rehearsal passed (39/39 checks, FK/integrity clean) |
| 2 | Branch origin helper + branch-aware travel (`/api/travel`, lead verification, checkout, manual booking, availability); no global Pensacola fallback for Tampa | Complete — branch origin authoritative; legacy env fallback Pensacola only; branch travel limit enforced; hold branch mismatch rejected |
| 3 | Dynamic readiness/capability: live branch evaluates real origin/calendar/staff/pricing/GBP/manager; Tampa activation possible through admin after real requirements met; GBP not booking prerequisite | Complete — tested with missing calendar rejection and full activation |
| 4 | Employee multi-branch + personal/alternate/temporary origin support; booking resource branch filtering; no cross-branch double-booking; branch capacity/planning crews per branch | Complete — public/roster, manual booking, scheduling conflict and payroll scope updated; branch planning crews tested |
| 5 | Dispatch dynamic origin + multi-branch eligibility; cross-branch timeline conflict; explanations retained | Complete — alternate/date-window origins, membership qualification, cross-branch conflict tested |
| 6 | Tax/ZIP configuration for Pasco/Pinellas/Hillsborough verified against FDOR DR-15DSS 2026/2027; tax tests | Complete — 7/7 TIP/DR-15DSS rates verified for 2026–2027; split ZIP fails closed; tax tests pass |
| 7 | Branch management workspace: manager, structured hours/holidays, GBP ID/Maps, pricing status, staff summary, origin geocode verification; employee profile origin/branch controls | Complete — admin fields/APIs + employee/dispatch UI implemented and checked |
| 8 | Tampa public page launch-ready (branded content, services, area, FAQs, metadata/schema/links; remains noindex until live) + branch review destination checks | Complete — prelaunch/live transformation verified on built HTML; 320/390/768/1440 visual checks clean; review context test passes |
| 9 | Integrated tests: branch pricing isolation, Tampa address qualification, missing origin, employee origins, multi-branch conflict, calendars/timezones/DST, scheduling, portal/CRM branch scope, tax, migration/recovery | Complete — unit 1,414 (1,413 pass, 1 pre-existing skip), browser 316/316, astro check 0 errors, 45 pages/2,854 links, rehearsal 92 migrations |
| 10 | Full validation, migration rehearsal, production backup/migrate/deploy, post-deploy verification, owner guide + PDF in Downloads | In progress — production backup/migration/deploy pending |

## Key code map

- `src/config/branches.ts`, `src/config/booking.ts`, `src/config/tax.ts`
- `src/lib/branches/settings.ts`, `registry.ts`, `public-visibility.ts` (+ new operations helper)
- `src/lib/travel/server-routing.ts`; `functions/api/travel.ts`; `functions/api/lead.ts`; `functions/api/estimate-checkout.ts`; `src/lib/estimate/verify.ts`; `src/lib/admin/manual-booking.ts`
- `src/lib/booking/service.ts`, `availability.ts`, `resources.ts`, `google-calendar.ts`
- `src/lib/dispatch/engine.ts`, `repository.ts`, `service.ts`; `functions/api/admin/dispatch.ts`
- `src/lib/pricing/store.ts`, `server.ts`; `functions/api/pricing.ts`
- `src/lib/employee/admin.ts`; `functions/api/admin/employees.ts`; `src/scripts/admin-employees.ts`
- `src/scripts/admin-branches.ts`; `src/pages/admin/index.astro`; `functions/api/admin/branches.ts`
- `src/pages/locations/tampa-bay.astro`; `src/lib/reviews/*`; `functions/api/admin/reviews.ts`
- `scripts/data/census-zcta-counties.json`
