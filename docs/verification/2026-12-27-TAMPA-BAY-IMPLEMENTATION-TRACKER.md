# Tampa Bay Multi-Location Implementation Tracker — 2026-12-27

**Status:** COMPLETE — implemented, independently tested, migrated, deployed and verified in production.
**Baseline:** `production-safe`/`main` at `dfca90e`; production deployment `5ea7bd8c-ab68-4125-9b3a-ebb2edb4a73f`; production D1 91 migrations / 152 tables.
**Release:** Tampa Bay source `5f655f0`; integrated mobile administration overhaul source `fce0014`; cloud deployment fix `2c77c91`; dispatch team roster fix `f950740`; Git-triggered production deployment **`caf2876d-e011-4c06-95d0-0a3e55e9449f`**; production D1 **92 migrations / 153 tables**, 0 foreign-key violations. Evidence: `docs/verification/2026-12-27-MOBILE-ADMIN-OVERHAUL.md` and `docs/verification/2026-12-27-TAMPA-OPERATIONAL-LAUNCH-CHECKLIST.md`.
**Objective:** make Sparkling Standard genuinely multi-location, implement Tampa Bay operations under the confirmed owner decisions, validate isolated tests, prepare admin-configurable launch, deploy a validated non-disruptive release, and produce owner guidance.

## Confirmed decisions incorporated

- Same LLC/brand/platform; branch `branch_tampa` in one database; no duplicate company, customer, employee, admin or Stripe account.
- Coverage: Pasco, Pinellas, Hillsborough; 132 approved ZCTAs; editable 20-mile initial one-way travel limit; county approval is not an address promise.
- Tampa initial default dispatch origin: Ridge Road & US Highway 19, Port Richey, FL 34668 — private/internal operating origin, verified from the production geocode resolver (`US-19 & Ridge Rd, Port Richey, FL 34668, USA`, lat `28.2804511`, lng `-82.7172131`, county Pasco, state FL, place type `intersection`).
- Public phone/email reused `(850) 426-8479` / `customer-service@sparkling-standard.com`; hours 7:00 AM–7:00 PM local; pricing starts from Pensacola source baseline with an independent branch price book; Hayli existing identity is manager and initial Tampa employee (no duplicate account/employee); second employee added by owner later; separate Tampa GBP once eligible; commercial/church remain proposal-based.
- Review requests remain manual only/off; vault/Turnstile/escrow remain deferred.
- Tampa remains prelaunch (`setup`/inactive) until the owner activates it after real operating capacity exists.

## Phase outcomes

| Phase | Scope | Status |
| --- | --- | --- |
| 0 | Baseline verification + tracker | Complete |
| 1 | Migration `0092`: branch manager/GBP fields, structured hours/holidays/planning capacity, employee multi-branch assignments, personal origin/preference fields, Tampa origin seed, Hayli Tampa membership, baseline settings | Complete — applied in production after verified backup; isolated 92-migration rehearsal passed 39/39 checks |
| 2 | Branch origin helper + branch-aware travel (`/api/travel`, lead verification, checkout, manual booking, availability); no global Pensacola fallback for Tampa; branch travel limit and hold-branch validation | Complete — authoritative branch origin; legacy env fallback Pensacola only; over-limit addresses require personal review and public availability withholds live slots |
| 3 | Dynamic readiness/capability: live branch evaluates real origin/calendar/staff/pricing/manager; owner activation through admin; GBP not a booking prerequisite | Complete — tested missing-calendar rejection and full activation |
| 4 | Employee multi-branch + personal/alternate/temporary origin support; booking resource branch filtering; cross-branch conflict protection; branch capacity/planning crews; payroll branch scope | Complete — public/roster, manual booking, admin scheduling and payroll paths updated |
| 5 | Dispatch dynamic origin + multi-branch eligibility; cross-branch timeline conflict; qualifications/equipment/transport/branch scope | Complete — alternate/date-window origins, membership qualification and cross-branch conflict tested |
| 6 | Tax/ZIP configuration for Pasco/Pinellas/Hillsborough verified against FDOR DR-15DSS 2026/2027; tax tests | Complete — Hillsborough 1.5%, Pasco 1%, Pinellas 1% county surtax; split ZIPs fail closed until county known; residential/STR non-taxable |
| 7 | Branch management workspace: manager, structured hours/holidays, GBP ID/Maps, pricing status, staff summary, origin/calendar diagnostics; employee/dispatch origin/branch controls | Complete |
| 8 | Tampa public page launch-ready (branded content, services, approved counties/travel explanation, FAQs, inquiry form, metadata/schema; remains noindex until live) + branch review destination checks | Complete — 320/390/768/1440 and live production 390/1440 visual checks show zero horizontal overflow and no console/resource errors |
| 9 | Integrated tests: branch pricing isolation, Tampa address/travel limit, missing origin, employee origins, multi-branch conflict, calendars/timezones, scheduling, portal/CRM branch scope, tax, migration/recovery | Complete — unit 1,414 (1,413 pass, 1 pre-existing skip), local browser 316/316, CI green after rerun, `astro check` 0 errors, 45 pages, 2,854 links, audit 0 unsupported claims |
| 10 | Full validation, rehearsal, production backup/migrate/deploy, post-deploy verification, owner guide + PDF | Complete — backup run `52145106747`, migration run `52145331309`, production deployment `1ca957ee-434a-40cb-8ae5-5ae3d592ca82`; evidence in `docs/verification/2026-12-27-TAMPA-BAY-EXPANSION.md` |

## Production verification summary

- Backup before migration: `sparkling-standard-backup-2026-12-27T17-29-24-complete.ssbk`, 291 files, 15,235,970 bytes, SHA-256 `435877834fe7a04eb46e7131d5a236f50f45ccb96633073e75774a613e5f41cf`; R2 and OneDrive copies independently verified; isolated restore passed (151 tables / 91 migrations).
- D1 migration: 92 migrations, 153 tables, 0 foreign-key violations; counts preserved (`appointments` 36, `leads` 59, `customers` 20, `booking_requests` 54, `review_requests` 1, `team_member_branches` 2).
- Production live checks: Tampa page 200 noindex prelaunch; sitemap excludes Tampa; service-area and careers remain Pensacola-only; `/api/availability` and `/api/availability-month` for Tampa return `branch_not_bookable`; `/api/pricing?branch=branch_tampa` returns 404; `/api/booking-status?branch=tampa-bay` confirms Google Calendar connected as **Sparkling Standard - Tampa Bookings**, timezone `America/New_York`, one real bookable anchor (Hayli), planning crews 0; Pensacola calendar remains connected and unchanged.
- No live charge, refund, booking, signature, customer/review message, calendar event or customer-data mutation was created.

## Owner activation steps (no deployment needed for routine settings)

1. **Team & dispatch:** Add the real second Tampa employee (or more) in Admin -> Employees; assign branches, workdays/hours, qualifications, equipment, transport and onboarding. In Dispatch & Coverage, configure Hayli and each employee's documented starting origin/preferred/alternate origin if not using the branch default. Dispatch recommendations require complete service/equipment/transport/origin setup.
2. **Branch settings:** Admin -> Branches & Launch -> Tampa Bay: review manager, public phone/email, hours, holidays, approved ZIPs and travel limit, origin, and service availability. Readiness checklist must have zero blockers.
3. **Pricing:** Pricing & Estimator Control -> Tampa Bay. Version 1 is already published from the Pensacola source baseline; edit and publish Tampa only as needed. Pensacola remains independent.
4. **Google Business Profile (external, optional for website booking):** once genuinely eligible, create/verify the separate Tampa profile, then record status/identifier/Maps/review URL in Branch settings. Automatic review requests stay off; send reviews manually only.
5. **Activate:** when real capacity exists, set Tampa lifecycle to `live` and save. Readiness validates manager/staff/origin/hours/calendar/pricing/contact/service area. The public page becomes indexable, joins the sitemap, and the estimate/booking/payment gates follow the saved settings without a deployment. Set `planning_crews` deliberately above 0 only if the owner accepts non-personnel planning capacity.
6. **Pause/revert:** set lifecycle to `paused` or services to `request_only` in Branch settings. Pensacola is unaffected.

## Key code map

- `migrations/0092_multi_location_tampa_operations.sql`
- `src/config/branches.ts`, `src/config/tax.ts`, `src/config/tax-zip-counties.ts`
- `src/lib/branches/operations.ts`, `registry.ts`, `settings.ts`, `public-visibility.ts`
- `functions/api/travel.ts`, `lead.ts`, `estimate-checkout.ts`, `booking-status.ts`, `admin/branches.ts`, `admin/readiness.ts`
- `src/lib/booking/resources.ts`, `availability.ts`, `service.ts`
- `src/lib/estimate/verify.ts`, `calculate.ts`, `types.ts`; `src/lib/travel/calculateTravelAdjustment.ts`
- `src/lib/dispatch/engine.ts`, `repository.ts`, `service.ts`; `functions/api/admin/dispatch.ts`
- `src/lib/employee/admin.ts`, `payroll.ts`; `src/lib/admin/manual-booking.ts`, `scheduling.ts`, `lead-persistence.ts`
- `src/lib/pricing/client.ts`; `src/scripts/estimate-wizard.ts`, `booking-calendar.ts`, `admin*.ts`
- `src/pages/locations/tampa-bay.astro`, `src/pages/service-area.astro`, `src/components/TampaInquiryForm.astro`, `TampaServiceAreaMap.astro`
- `functions/_middleware.ts`; `src/pages/admin/index.astro`
- `tests/multi-location.test.ts`, `tests/tax-engine.test.ts`, `tests/travel-policy.test.ts`, `tests/booking-availability.test.ts`, `tests/booking-calendar.test.ts`, `tests/branch-*.test.ts`, `tests/browser/tampa-inquiry.test.mjs`, `tests/browser/ui-improvements.test.mjs`
- Release evidence: `docs/verification/2026-12-27-TAMPA-BAY-EXPANSION.md`
