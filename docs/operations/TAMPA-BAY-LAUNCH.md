# Tampa Bay launch state

> **2026-12-27/28 final production activation:** Tampa Bay is **live / active** in source `8789fa8`
> / Cloudflare Pages production deployment `cdd0bd47-570f-4dc6-b99f-27cf4e43122a` (automated Git
> deployment from `main`). See `docs/verification/2026-12-27-TAMPA-BAY-FINAL-ACTIVATION.md`.
> Public estimates, booking requests, live availability where staffed and payments are active for
> approved Pasco, Pinellas and Hillsborough County addresses. Pensacola remains live and unchanged.

## Current state (verified in production)

- Branch ID: `branch_tampa`; lifecycle `live`; status `active`.
- Public page: `/locations/tampa-bay/` - 200, `index, follow`, canonical
  `https://sparkling-standard.com/locations/tampa-bay/`, included in `sitemap-0.xml`.
- Public services: residential estimator/booking with live availability where staffing supports it;
  dates without confirmed staffing can still be submitted as a pending-assignment request for
  operational review (no hold, no payment collected). Commercial/church remain proposal-based.
- Staff: Hayli's existing employee identity (`team_hayli`) is assigned to Pensacola and Tampa through
  `team_member_branches`; no duplicate employee/admin account. `planning_crews = 0` for Tampa, so no
  non-personnel capacity is fabricated. Additional employees are an owner action.
- Manager: active owner account (Hayli) is configured as Tampa operations manager.
- Public contact: `(850) 426-8479`, `customer-service@sparkling-standard.com`; hours 7:00 AM-7:00 PM
  Eastern, seven days (structured hours editable in admin).
- Coverage: **127** approved Census ZCTAs whose majority land area is in Pasco, Pinellas or
  Hillsborough; county/ZIP territory determines eligibility. Travel is an operational planning metric
  with editable advisory thresholds (warning 25 mi / elevated 50 mi one-way); no hard 20-mile booking
  rejection. Pensacola keeps its existing 45-mile blocking policy.
- Private operating origin: Ridge Road & US Highway 19, Port Richey, FL 34668, verified via production
  geocode (`28.2804511, -82.7172131`; Pasco County). Internal only; never published or used as a GBP
  address. Editable in Branches & Launch.
- Tampa calendar: production **Sparkling Standard - Tampa Bookings**, bound to `GOOGLE_CALENDAR_ID_TAMPA`,
  verified connected in `America/New_York`; admin confirm/reschedule now use this branch calendar/timezone.
- Pricing: existing published Tampa version 1 matches the Pensacola/source baseline fingerprint
  `2026-10-25.engine-calibration-supportive-tax.v1.49705bdc08ec90b4`; each branch has an independent
  price book and owner edits to Tampa do not change Pensacola.
- Google Business Profile: recorded as `prepared` with supplied public share link
  `https://share.google/SENvgzIz7X3eXf5mS`, canonical Maps URL, Place ID
  `ChIJi_Vpj_skGSsRgFv1McDwZ8g`, and review URL
  `https://g.page/r/CYBb9THA8GfIEBM/review`. Verification status was not established from the public
  listing and is not a website-booking blocker. Automatic review requests remain off.

## How branch behavior works

- The saved branch row drives public capability in `src/lib/branches/registry.ts`; readiness in
  `src/lib/branches/settings.ts` evaluates real staffing via branch membership, an active manager/owner,
  a branch calendar binding, a saved origin, travel limit, hours, services, service area and a published
  branch price book. GBP verification is warning-only.
- The saved branch dispatch origin is authoritative for public booking, pricing/travel verification,
  manual booking and dispatch. Legacy `TRAVEL_ORIGIN` is a Pensacola-only fallback; Tampa never borrows it.
- Public availability, quote verification and checkout accept every approved county/ZIP service
  address. Tampa travel thresholds raise internal operational warnings/alerts only; Pensacola's
  legacy blocking limit remains unchanged.
- Employees may belong to multiple branches. Public booking resources, manual booking, admin scheduling
  and dispatch use membership; cross-branch appointments block the same employee in both branches.
- Employee starting origins support branch default, documented personal address, alternate/temporary
  address with an optional date window, and prior appointment routing for later visits. Private address
  details are owner-only in admin/API responses and never exposed to customers.
- Public page activation is runtime-controlled by branch lifecycle (`live` + `active`): middleware flips
  robots/title/description/content, service-area and careers reveal Tampa, and sitemap gains the Tampa
  URL without a deployment. Setting lifecycle back to `paused` or services to `request_only` turns
  public booking back off; Pensacola is independent.

## Owner post-activation checklist (no deployment required)

1. **Complete Hayli's dispatch profile (recommended):** Admin → Schedule → Dispatch & Coverage →
   `Team Schedule` → `Employee Dispatch Profile`; record documented service categories, equipment,
   transportation, workdays/shift and preferred/registered/alternate starting location. This clears
   internal urgent dispatch-profile alerts and enables dispatch recommendations. It is not required
   for public booking.
2. **Add real Tampa employee(s):** Admin → Schedule → Dispatch & Coverage → `Team Schedule` → Team
   → Add team member; then Admin → Team → Employees & Payroll → `Open file` for branch membership,
   qualifications, onboarding and pay; configure availability/dispatch profile. For a second
   simultaneous crew, an additional Lead/Solo bookable employee is required. Multi-person work that
   cannot yet be staffed is captured as pending-assignment review rather than rejected.
3. **Branch settings:** Admin → Settings → Branches & Launch → Tampa Bay: review manager, contact,
   hours/holidays, approved ZIPs/counties, travel enforcement mode and warning/elevated thresholds,
   origin, GBP fields and lifecycle. Set lifecycle `paused` or a service mode to `request_only` at any
   time to stop public online booking for that branch; Pensacola is independent.
4. **Pricing:** Admin → Settings → Pricing & Estimator Control → select Tampa Bay to edit/publish the
   independent Tampa price book. Leave Pensacola untouched unless intentionally updating it.
5. **Google Business Profile:** update status/identifier/profile URL/Maps URL/review URL in Branches &
   Launch after genuine external verification; automatic review requests remain off. Manual review
   invitations can be sent from Sales & Marketing → Reviews once completed Tampa services exist.
6. **Operate safely:** review Today dashboard booking-review alerts (urgent/critical), Calendar &
   Requests pending-assignment queue (confirm/propose/reschedule/decline) and Dispatch & Coverage.
   Two-person/otherwise unstaffed requests remain pending review with no payment collected.

## Tax and commercial facts

- Florida 2026 and 2027 county surtax verified from official FDOR DR-15DSS/DR-15DSS 2027/TIP sources:
  Hillsborough 1.5%, Pasco 1%, Pinellas 1% (Escambia 1.5%, Santa Rosa 1%).
- Residential and STR cleaning remain non-taxable in Florida under current rules; commercial/church
  cleaning follow taxable/exemption rules. Cross-county ZIPs fail closed for review until the confirmed
  address county is known. Rates verify through 2027 and fail closed after 2027-12-31.
- Commercial/church Tampa work remains proposal -> signed agreement -> owner-issued invoice payment
  link; commercial public checkout remains disabled by owner policy. No separate Stripe account.

## Owner/accountant confirmations

- Insurance/registration readiness was owner-confirmed for this activation. Florida business-tax and
  local compliance remain the owner's ongoing responsibility; surtax table verifies 2026–2027 and
  fails closed after 2027-12-31 until re-verified.
- Staffing is thin (one active/bookable Tampa employee); additional capacity is an owner action.
- GBP verification status was not established from the public listing; it is recorded as prepared and
  does not block website booking.

## Not claimed

No second employee, GBP verification, service revenue, local phone, or live payment charge is implied.
Production verification created no customer, charge, booking, hold, signature, message, calendar event
or review request.
