# Tampa Bay Final Production Activation — 2026-12-27/28

**Repository:** `C:\Users\thoma\Documents\Sparkling-Standard-Master\01-Website-Repository`  
**Branch:** `production-safe` / `main`  
**Starting production source:** `923c1b9`  
**Application release commit:** `8789fa8` (`Activate Tampa Bay branch with advisory travel and operational booking review`)  
**Production deployment:** `cdd0bd47-570f-4dc6-b99f-27cf4e43122a` (Cloudflare Pages automated Git deployment from `main`, source `8789fa8`, Active)  
**Production D1:** `82af5623-e4a0-48c5-b5da-b3aea5e84105` — **93 migrations**, **153 tables**, zero foreign-key violations.

## Outcome

Tampa Bay (`branch_tampa`) is **live / active** and publicly available in production under the existing Sparkling Standard legal entity, domain, CRM, phone number, email routing, Stripe account and pricing baseline. Pensacola remains live and unchanged.

- Confirmed public location URL: `https://sparkling-standard.com/locations/tampa-bay/`
- Approved Google Business Profile website URL: `https://sparkling-standard.com/locations/tampa-bay/`
- Best Google Business Profile booking URL: `https://sparkling-standard.com/estimate/residential/?utm_source=google&utm_medium=gbp&utm_campaign=tampa_bay_booking`
- Tampa Google Business Profile share/profile link recorded: `https://share.google/SENvgzIz7X3eXf5mS`
- Resolved canonical Maps URL: `https://www.google.com/maps/place/Sparkling+Standard+Cleaning+Co.+-+Tampa/@28.0323,-82.5381859,9z/data=!3m1!4b1!4m6!3m5!1s0x2b1924fb8f69f58b:0xc867f0c031f55b80!8m2!3d28.0323!4d-82.538186!16s%2Fg%2F11_2pzzjxx`
- Verified Google Place ID: `ChIJi_Vpj_skGSsRgFv1McDwZ8g`
- Tampa Google review URL: `https://g.page/r/CYBb9THA8GfIEBM/review`
- GBP verification status is recorded as `prepared`, not `verified`; Google verification/claim status was not established from the public listing (public listing displayed edit/add-information controls). Verification remains not required for website booking. Automatic review requests remain disabled.

## What changed

### 1. Service area determines eligibility; travel is advisory for Tampa

- Removed the 20-mile hard booking restriction from Tampa public availability, estimate verification, checkout and administrative booking. Tampa service eligibility is enforced by the approved county/ZIP service area (`Pasco`, `Pinellas`, `Hillsborough`) with address-county verification when the server resolves the address county.
- Corrected the Tampa ZCTA registry from 132 to **127** ZCTAs by removing ZCTAs dominated by unrelated counties (`33597`, `33809`, `33810`, `33849`, `33860`); `34609` (Hernando) remains outside. The same five entries were removed from the Tampa tax registry.
- Added branch-configurable travel policy:
  - `travel_enforcement_mode` (`warn` for Tampa; `block` preserved for Pensacola)
  - `travel_warning_miles` (Tampa 25; editable in Admin → Settings → Branches & Launch)
  - `travel_critical_miles` (Tampa 50; editable)
- Tampa advisory warnings are stored as internal operational warnings and alerts; they never reject an otherwise eligible customer. Pensacola's existing 45-mile blocking travel policy and driving-time policy remain intact.
- Branch-aware travel policy is applied consistently across `/api/travel`, public estimates, quote verification, checkout, availability, manual booking and UI-estimated contexts.

### 2. Operational review path when staffing/capacity cannot be confirmed

- Customers can select a preferred date/window and submit a reservation request even when live staffing/capacity cannot confirm a slot. The booking calendar now offers an explicit “Request review” mode for dates without automated staffing capacity.
- The submission is persisted in the existing `booking_requests` workflow as `assignment_status = 'pending_assignment'` with the server-derived requested slot, duration, crew requirement and review reason. It is also stored as a non-guaranteed R2 pending request for admin confirmation/reschedule/decline.
- The customer receives accurate “request received / pending staffing review / no payment collected” messaging. No hold is fabricated, no appointment is created and no payment is collected for a pending-review booking.
- Management confirms, proposes another time, reschedules, declines or closes the request in the existing Schedule/Calendar & Requests workflow. Confirmation revalidates availability and crew capacity, uses the branch calendar and timezone, and resolves the associated operational alert.
- Hayli's existing active/bookable/solo/lead employee identity remains the only Tampa employee; no qualifications, availability, equipment, transport or personal address were invented.

### 3. Urgent/critical operational notifications

- Added persistent `booking_review` operational alerts with `critical` / `urgent` severity, deduplicated per booking reference/issue, visible in the existing Today dashboard alert system, and actionable through existing acknowledge/investigate/resolve controls.
- Alerts include branch, customer, service, requested date/window, booking/reservation ID, problem, recommended action and a direct admin link (`/admin/?view=calendar&request=<id>`); the admin now opens the linked request automatically.
- Notification routing uses existing communications channels/event keys (critical: `critical_operational_failure`; urgent: `booking_request`; escalation: `owner_escalation`); no paid SMS service was added.
- Critical conditions include no available qualified employee/crew and confirmed upcoming appointments that cannot be fulfilled. Urgent conditions include pending assignment, crew size exceeding available capacity, significant travel distance/time warning, and incomplete employee dispatch profile.
- The scheduled internal booking-health probe now also runs escalation for unresolved upcoming appointments (deduplicated per appointment/start/issue).

### 4. Branch calendar routing fixes

- Fixed administrative request confirmation, rescheduling and calendar-resource sync to use the branch-bound Google Calendar and branch timezone (Tampa `America/New_York`, Pensacola `America/Chicago`). Previously the admin confirmation path could use the default Pensacola calendar/timezone.
- Fixed manual-booking confirm/reschedule/cancel to use the branch-bound calendar environment.
- Administrative request time proposals now interpret datetime-local values in the request branch timezone.

### 5. Tampa activation and website

- Migration `0093_tampa_bay_production_activation.sql` adds the travel-policy and review columns, updates Tampa to `live` / `active`, records the GBP identifiers/URLs/review URL, sets advisory travel mode with 25/50 thresholds, clears the prelaunch launch note and writes the corrected 127-ZCTA territory.
- Production verified: `/locations/tampa-bay/` returns 200 with `index, follow`, new Pasco/Pinellas/Hillsborough title/description, canonical `https://sparkling-standard.com/locations/tampa-bay/`, live CTA visible and prelaunch copy removed; sitemap includes Tampa; service-area and careers pages show Tampa; structured data includes the Tampa `Service` node and county `areaServed`.
- Google review links are branch-specific (Tampa review URL above; Pensacola retains `https://g.page/r/CXAcv1Pp7OI2ECE/review`). Automatic review sending remains disabled.
- Payment capabilities were preserved unchanged (live Stripe checkout, saved cards, manual charges, recurring collection, portal billing, refunds, invoice payment, authorization, duplicate prevention, reconciliation). No live charge, refund or customer message was created; commercial/church remain proposal-based.

## Production release evidence

### Pre-migration backup

- Workflow: `Encrypted off-site backup` run **`52212997951`** on `main`, 2026-12-28T02:55:21Z, **success** (all steps).
- Archive: `sparkling-standard-backup-2026-12-28T02-56-20-complete.ssbk`, 291 files, 15,242,036 bytes.
- SHA-256: `17904fadf62d8fc587a5a298602965763ffaca50c7238cdb9cf1d808d303a7c2`.
- R2 verified: true; OneDrive verified: true; isolated restore passed: true (restored D1 integrity ok, 152 tables, 92 migrations).
- `backup_runs` recorded `github-backup-52212997951` success at `2026-12-28T02:56:38.719Z`.

### Production D1 migration

- Workflow: `Apply production D1 migrations` run **`52214453662`** on `production-safe`, **success**.
- Final state: **93 migrations**, **153 tables**, `PRAGMA foreign_key_check` empty.
- Business data preserved: customers 20, appointments 36, booking_requests 54 (same as baseline).
- Tampa row verified: `status=active`, `lifecycle_status=live`, `America/New_York`, `travel_enforcement_mode=warn`, warning 25 / critical 50, `gbp_status=prepared`, GBP Place ID/share/Maps/review URLs populated, review automation 0, `launch_ready_at` set. Pensacola remains `block`, 45-mile limit, verified GBP and existing review URL.

### Cloudflare deployment and live verification

- GitHub `main` push `923c1b9..8789fa8` triggered automated Cloudflare Pages deployment **`cdd0bd47-570f-4dc6-b99f-27cf4e43122a`** (Active, branch `main`, source `8789fa8`). No manual Wrangler upload was needed.
- Live `/locations/tampa-bay/` -> 200, `index, follow`, canonical URL, Tampa title/description, live CTA, no prelaunch copy; sitemap has Tampa URL; `/service-area/` renders multi-region; `/careers/` includes Tampa.
- Live `/api/pricing?branch=branch_tampa` -> 200, version 1, fingerprint `2026-10-25.engine-calibration-supportive-tax.v1.49705bdc08ec90b4` (matches Pensacola baseline).
- Live `/api/booking-status?branch=tampa-bay` -> calendar connected, `Sparkling Standard - Tampa Bookings`, `America/New_York`, 1 real bookable resource / 1 anchor, planning crews 0; booking store and travel origin configured.
- Live `/api/travel` with confirmed coordinates: `33543` (Pasco >20 miles) -> 34.9 mi, `33710` (Pinellas) -> 34.5 mi, `33602` (Hillsborough) -> 40.9 mi; all accepted in Tampa advisory mode. `34609` (Hernando) and `33810` (Polk-dominated) rejected with `outside_service_area`.
- Live `/api/availability` (2027-01-05, 120 min) for Pasco `33543`, Pinellas `33710`, Hillsborough `33602` -> enabled, branch `branch_tampa`, available with 12 returnable slots each; Eastern Time.
- Live `/api/estimate-checkout` -> 200, `enabled:true`, `mode:"live"`, `facilityEnabled:false`, all payment checks true.
- Live `/api/lead-readiness` -> 200, `ready:true`; `/api/admin/auth` configured, setup required false; unauthenticated admin/portal APIs return 401.
- Live `/admin/` built asset `/_astro/index.astro_astro_type_script_index_0_lang.CJcUqIMm.js` SHA-256 matched local build `dc20362d2a0e9dc5456a560b8b9d86b8b599c153565f74c015267fc031f93403`.
- Read-only verification created no customer, booking, hold, appointment, charge, refund, calendar event or message.

## Validation evidence

| Gate | Actual result |
| --- | --- |
| `npm run check` | 0 errors, 0 warnings, 213 hints (438 files) |
| `npm run verify` (`check` + `build` + `validate`) | passed; 45 pages, 37 unique titles, 2,854 internal links |
| `npm test` | **1,422 tests: 1,421 pass, 1 pre-existing skip, 0 fail** |
| New focused unit tests | `tests/tampa-production-activation.test.ts` (8 tests) |
| `npm run test:browser` | **324/324 pass** (includes new Tampa pending-review browser test) |
| `npm run test:cross-browser` | **2/2 pass** (Firefox, WebKit) |
| `npm run smoke` | 21 pages passed |
| `npm run perf:budget` | 9 checks across 45 pages passed |
| `npm run migrations:rehearse` | PASS — 81 baseline + 12 pending = 93; 39 checks |
| `npm run integrity` | Source integrity passed |
| `npm run audit:facts` | No unsupported factual claims detected |
| GitHub CI (`validate` on main/production-safe) | See latest run status in GitHub (`52214582972` / `52214440419`); local equivalent suites passed above |

## Remaining operational limitations (honest)

- Only Hayli's existing employee identity is active/bookable for Tampa. Her Employee Dispatch Profile is still incomplete (service categories, equipment, transportation, personal starting origin not configured). This does **not** block public booking or the single-person confirmed path; it does generate an internal urgent dispatch-profile alert and keeps automatic dispatch recommendations blocked. Multi-person work that cannot be staffed goes to pending assignment review.
- Tampa GBP is recorded as `prepared`; verification/claim status was not established from the public listing. Website booking, estimates and payments do not depend on GBP verification. Automatic review requests remain off; manual review sends can use the supplied review URL.
- Commercial and church services remain proposal-based; public commercial checkout remains intentionally disabled by owner policy.
- No live payment, refund, saved-card enrollment or customer communication was executed during verification; owner will perform first live payment acceptance.
- Florida surtax table verifies 2026–2027 and fails closed after 2027 until re-verified.

## Where the owner can update later

- **Hayli's dispatch profile / new employees:** Admin → Schedule → Dispatch & Coverage → `Team Schedule` tab → Add team member; then Admin → Team → Employees & Payroll → employee `Open file` for branch membership, qualifications, onboarding, pay; then Dispatch & Coverage → `Employee Dispatch Profile` for services, equipment, transportation, workdays/shift, preferred/registered/alternate starting location and time off. No source changes or deployment required.
- **Service area / travel warning thresholds / hours / GBP links / lifecycle:** Admin → Settings → Branches & Launch → select Tampa Bay; edit approved ZIPs/states, travel policy mode and warning/elevated thresholds, hours, GBP fields and review URL, or set lifecycle Paused to stop public booking. Save requires the owner settings permission.
- **Tampa pricing:** Admin → Settings → Pricing & Estimator Control → select Tampa Bay; edit/publish the independent Tampa price book.
- **Operations queues:** Today dashboard shows booking-review alerts and escalation; Schedule / Calendar & Requests shows pending-assignment requests for confirmation, time proposal, decline or close.
