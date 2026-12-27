# Tampa Bay Multi-Location Expansion — Production Release Evidence

**Date:** 2026-12-27  
**Branch:** `production-safe` / `main`  
**Start HEAD:** `dfca90ec27bb7cc6324fe82bc9fbb2e7e84164b2`  
**Release HEAD:** `5f655f088000dc9fcbeed07e0ecea1a143c5a611`  
**Production deployment:** `1ca957ee-434a-40cb-8ae5-5ae3d592ca82` (Cloudflare Pages, project `sparkling-standard-cleaning`, branch `main`)

## Outcome

Sparkling Standard is now a multi-location application with a second operating branch, `branch_tampa`, under the existing company, domain, database, payment account and brand. Tampa is configured and deployable but intentionally remains **`setup` / inactive** until the owner confirms real staffing and activates it through Admin → Branches & Launch. No public Tampa booking, payment, live price exposure, calendar event, customer message or customer-data mutation was enabled.

The prior production activation release (`dfca90e`) was preserved; Pensacola stays live on its existing calendar, origin fallback, pricing baseline and contact details.

## Implemented architecture

- **Branch operating profile:** migration `0092_multi_location_tampa_operations.sql` adds branch manager, Google Business Profile identifiers/Maps URL, structured hours/holidays, planning-crew capacity, origin verification/launch timestamps; employee personal-origin eligibility/preference/verification and `team_member_branches` assignments; seeds Hayli's existing employee identity for Tampa, Tampa's verified private origin at Ridge Road & US Highway 19, Port Richey, FL 34668 (`28.2804511, -82.7172131`), shared phone/email, 7:00 AM–7:00 PM hours, 132 approved ZCTAs, 20-mile initial travel limit, `planning_crews = 0` for Tampa, and manager = active owner account. Tampa remains `inactive`/`setup`.
- **Origin and travel authority:** `src/lib/branches/operations.ts` resolves the saved branch origin as authoritative for public booking, pricing/travel verification, manual booking and dispatch; legacy `TRAVEL_ORIGIN` is a Pensacola-only fallback and Tampa never uses the Pensacola origin. Branch travel limits are carried into `/api/travel`, quote verification, checkout and public availability; verified routes beyond the limit require personal review and public availability withholds actionable slots. Booking holds are rejected if their stored branch differs from the resolved checkout branch.
- **Dynamic readiness/capability:** branch capabilities now derive from the saved branch row rather than static Pensacola assumptions. Owner activation via the admin API/workspace evaluates real staffing via branch membership, manager/owner availability, branch calendar/env binding, saved origin, travel limit, structured hours, service area, services and a published branch price book. GBP verification is encouraged but explicitly not a website-booking prerequisite. Invalid activation fails closed with named blockers.
- **Employee multi-branch and starting origins:** employees can belong to both branches through `team_member_branches`; public roster loading, booking resources, manual booking, scheduling conflict checks, payroll interval scope and dispatch all honor branch membership. Starting origins support branch default, documented personal address, temporary/alternate location with optional date window, and prior-appointment routing for subsequent visits. Every crew member's origin is evaluated for shared transport, and cross-branch appointments block the shared employee's availability in both branches. Dispatch dashboard origin details remain owner-only.
- **Branch pricing/tax:** branch pricing remains independent (`pricing_versions.branch_id`); production Tampa version 1 matches the Pensacola/source baseline fingerprint `2026-10-25.engine-calibration-supportive-tax.v1.49705bdc08ec90b4`, while Pensacola continues on the source baseline. The estimator reloads branch pricing after address/travel branch resolution. 2026 and 2027 Florida surtax rates were verified from official FDOR DR-15DSS/TIP sources: Hillsborough 1.5%, Pasco 1%, Pinellas 1% (Escambia 1.5%, Santa Rosa 1%); residential and STR cleaning remain non-taxable in Florida, commercial/church tax rules remain, and cross-county ZIPs fail closed until the confirmed county is known.
- **Tampa public experience:** `/locations/tampa-bay/` is now a polished, mobile-first regional services page with approved counties, services, proposal explanation, FAQs, phone/email and Tampa inquiry form. It remains prelaunch `noindex, nofollow`; middleware flips it to indexable, swaps prelaunch notices/live CTAs, updates title/description and injects the page into `sitemap-0.xml` after owner activation without a rebuild. Service-area and careers pages remain Pensacola-only while Tampa is inactive.
- **Admin workspace:** Branches & Launch includes manager selector, planning crews, opening/closing times, operating days, holidays, GBP identifier/Maps URL, staff/pricing summary and origin/calendar diagnostics. Employee profiles include multi-branch assignment. Dispatch profiles expose preferred starting origin, personal-origin eligibility and alternate/temporary origin fields with private address autocomplete. Booking calendar time labels/timezone follow the server branch timezone (Eastern for Tampa).

## Production release sequence and evidence

1. **Baseline read-only verification:** production D1 at 91 migrations / 152 tables; `branch_pensacola` live/active, `branch_tampa` setup/inactive; 132 Tampa ZCTAs; production Tampa pricing version 1 published; Hayli existing active bookable `team_hayli` identity; production Tampa page returned 404 before release.
2. **Pre-migration backup:** GitHub workflow `Encrypted off-site backup` run **`52145106747`** (`main`, success, all 21 steps). Archive `sparkling-standard-backup-2026-12-27T17-29-24-complete.ssbk`, 291 files, 15,235,970 bytes, SHA-256 `435877834fe7a04eb46e7131d5a236f50f45ccb96633073e75774a613e5f41cf`; R2 and OneDrive copies independently downloaded/verified; isolated restore passed (`restored-d1.sql`, integrity ok, 151 tables, 91 migrations).
3. **Production migration:** workflow `Apply production D1 migrations` run **`52145331309`** from `production-safe` (`confirmation=APPLY`, success). Final state: **92 migrations**, **153 tables**, `PRAGMA foreign_key_check` clean. Business record counts preserved: appointments 36, leads 59, customers 20, booking_requests 54, review_requests 1; `team_member_branches` = 2 (Hayli: Pensacola + Tampa). Tampa branch is configured (`travel_limit_miles` 20, `planning_crews` 0, origin coordinates/address, manager owner account) and remains `inactive`/`setup`.
4. **Cloudflare deployment:** Git-triggered Production deployment `c89718c3-9236-44e0-a494-29c6b979e455` failed at the Pages platform stage as in prior releases; the validated `dist/` build from `5f655f0` was uploaded directly with Wrangler and became Production deployment **`1ca957ee-434a-40cb-8ae5-5ae3d592ca82`** (`1ca957ee.sparkling-standard-cleaning.pages.dev`).
5. **CI:** commit `5f655f0` `validate` and cross-browser checks passed; the browser job hit a pre-existing flaky admin-navigation viewport wait on the first attempt and passed on rerun (`52145679454` final conclusion **success**).

## Validation

| Check | Actual result |
| --- | --- |
| `npm run check` | **0 errors, 0 warnings**, 213 hints (437 files) |
| `npm test` | **1,414 tests; 1,413 pass, 1 pre-existing skip, 0 fail** |
| `npm run test:browser` (local) | **316/316 pass** |
| `npm run verify` (`check` + `build` + `validate`) | **0 errors**, 45 pages, 37 unique titles, **2,854 internal links resolve**, marketing registry/QR/GTM/checklist checks pass |
| `npm run migrations:rehearse` | **PASS** — 81 baseline + 11 pending = **92 migrations**, 39/39 checks, fresh install clean, FK/integrity clean |
| `npm run integrity` | **Source integrity check passed** |
| `npm run audit:facts` | **No unsupported factual claims detected** |
| CI (`validate`, browser, cross-browser) | **Success** (`52145679454`, browser passed on rerun) |
| Tampa visual checks | Local built and live production page at 320/390/768/1440 (production 390/1440): status 200, **overflow 0**, no failed requests/console errors, prelaunch notice visible, live CTA hidden, Tampa inquiry form present |

### Live production verification after deployment

- `https://sparkling-standard.com/locations/tampa-bay/` → **200**, title `Tampa Bay Cleaning Services | Sparkling Standard`, `robots: noindex, nofollow`, prelaunch content visible, `data-tampa-live` hidden.
- `https://sparkling-standard.com/sitemap-0.xml` → no Tampa URL; Pensacola URL present.
- `https://sparkling-standard.com/service-area/` → remains single-region Pensacola presentation; multi-region markup absent.
- `https://sparkling-standard.com/careers/` → Tampa public content absent.
- `https://sparkling-standard.com/api/availability?date=2027-01-05&durationMinutes=120&lat=28.28&lng=-82.72&zip=34668` and `/api/availability-month` → `enabled:false`, `reason:branch_not_bookable`, no slots/days.
- `https://sparkling-standard.com/api/pricing?branch=branch_tampa` → 404 `branch_not_bookable`.
- `https://sparkling-standard.com/api/booking-status?branch=tampa-bay` → calendar **connected**, branch-bound, name **Sparkling Standard - Tampa Bookings**, timezone **America/New_York** (expected match), one real bookable resource/anchor (Hayli), planning crews 0, origin configured. Read-only probe `probe=1` returned `ok:true`, reason null, `planningCapacityUsed:false`, 0 slots for the 8-labor-hour/120-minute probe because only one real cleaner exists and no non-personnel capacity is fabricated.
- `https://sparkling-standard.com/api/booking-status` (Pensacola) → calendar connected, **America/Chicago**, planning crews 2; `probe=1` returned 29 slots with planning capacity used, confirming the live branch engine still works.
- `/api/lead-readiness` → `ok:true, ready:true` with existing owner/customer email/database/photo storage checks true and Turnstile owner-deferred (`false`).
- No live charge, refund, booking, hold, signature, customer/review message, calendar event or destructive data change was created by verification.

## Files changed

- New: `migrations/0092_multi_location_tampa_operations.sql`, `src/lib/branches/operations.ts`, `src/config/tax-zip-counties.ts`, `tests/multi-location.test.ts`, `docs/verification/2026-12-27-TAMPA-BAY-IMPLEMENTATION-TRACKER.md`, `docs/verification/2026-12-27-TAMPA-BAY-EXPANSION.md`.
- Modified (application): `functions/_middleware.ts`; `functions/api/{travel,lead,estimate-checkout,booking-status}.ts`; `functions/api/admin/{branches,readiness,dispatch}.ts`; `src/config/{branches,tax}.ts`; `src/lib/branches/{registry,settings,public-visibility}.ts`; `src/lib/booking/{resources,availability,service}.ts`; `src/lib/dispatch/{engine,repository,service}.ts`; `src/lib/employee/{admin,payroll}.ts`; `src/lib/estimate/{verify,calculate,types}.ts`; `src/lib/travel/calculateTravelAdjustment.ts`; `src/lib/admin/{manual-booking,scheduling,lead-persistence}.ts`; `src/lib/pricing/client.ts`; `src/scripts/{admin,admin-branches,admin-employees,booking-calendar,estimate-wizard}.ts`; `src/components/{TampaInquiryForm,TampaServiceAreaMap}.astro`; `src/pages/{admin/index,locations/tampa-bay,service-area}.astro`.
- Tests updated: `tests/{api,booking-availability,booking-calendar,branch-readiness,branch-reviews,branch-topology,scheduling-conflict-matrix,tax-engine,travel-policy}.test.ts`; `tests/browser/{tampa-inquiry,ui-improvements}.test.mjs`.

## Residual owner actions / intentional limits

- **Tampa public booking is not active yet.** This is intentional: only one real bookable employee (Hayli) exists for Tampa and planning capacity is 0, so the branch must remain inactive until the owner adds real staffing/capacity and activates it.
- **Owner configuration before activation:** second real Tampa employee(s) and employee branch/hours/qualifications/equipment/transport/onboarding; Hayli and other employees' dispatch origin preferences (personal/alternate if desired); review/edit Tampa pricing if changing from the baseline; verify branch travel limit (20 one-way miles default may exclude parts of Hillsborough/Pinellas from online booking until deliberately adjusted); review hours/holidays/manager/contact; confirm local business/insurance/legal readiness; then set lifecycle `live`.
- **Google Business Profile:** separate Tampa profile not created yet; owner will create/verify externally later and record status/ID/Maps/review URL. Not required for website booking. Automatic review requests remain off; review URL currently blank.
- **Dispatch recommendations:** require complete employee service/equipment/transport/origin setup; Hayli's existing production profile still needs owner review for dispatch readiness even though she is a valid public booking resource.
- **No new paid services or credentials:** zero additional spending; existing Google Calendar/Maps/geocode and Stripe infrastructure reused; no new Stripe account. Vault/Turnstile/key-escrow remain deferred.
- **Observed operational issue (not product defect):** Cloudflare Git-triggered production build fails at the Pages platform stage for this repository; direct Wrangler upload of the validated build is the verified fallback. CI admin mobile packet-preview test had one flaky viewport wait and passed on rerun.
- Tax rates verified 2026–2027; after 2027 the tax table intentionally fails closed until re-verified. Owner/accountant should confirm business-tax registration and local compliance.
