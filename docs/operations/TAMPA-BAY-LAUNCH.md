# Tampa Bay launch state

> **2026-12-27 production release:** Tampa Bay multi-location operations are implemented and deployed
> in source `5f655f0` / production deployment `1ca957ee-434a-40cb-8ae5-5ae3d592ca82`.
> See `docs/verification/2026-12-27-TAMPA-BAY-EXPANSION.md` for full evidence and the owner launch
> guide in `C:\Users\thoma\Downloads\Sparkling-Standard-Tampa-Bay-Launch-2026-12-27\`.
> Tampa remains intentionally **prelaunch** (`setup` / inactive, no public booking/payment) until the
> owner adds real operating capacity and activates it in Admin -> Branches & Launch.

## Current state (verified in production)

- Branch ID: `branch_tampa`; lifecycle `setup`; status `inactive`.
- Public page: `/locations/tampa-bay/` — 200, polished prelaunch page, `noindex, nofollow`, not in sitemap.
- Inquiry intake: enabled through the Tampa-specific form; creates a Tampa inquiry, never a booking.
- Public estimates/pricing/availability/booking/payment: disabled at the server until the branch is live.
- Staff: Hayli's existing employee identity (`team_hayli`) is assigned to Pensacola and Tampa through
  `team_member_branches`; no duplicate employee/admin account. `planning_crews = 0` for Tampa, so no
  non-personnel capacity is fabricated. A second real employee is an owner action.
- Manager: active owner account (Hayli) is configured as Tampa operations manager.
- Public contact: `(850) 426-8479`, `customer-service@sparkling-standard.com`; hours 7:00 AM–7:00 PM
  Eastern, seven days (structured hours editable in admin).
- Coverage: 132 approved Census ZCTAs in Pasco, Pinellas and Hillsborough; editable 20-mile initial
  one-way travel limit.
- Private operating origin: Ridge Road & US Highway 19, Port Richey, FL 34668, verified via production
  geocode (`28.2804511, -82.7172131`; Pasco County). Internal only; never published or used as a GBP
  address. Editable in Branches & Launch.
- Tampa calendar: production **Sparkling Standard - Tampa Bookings**, bound to `GOOGLE_CALENDAR_ID_TAMPA`,
  verified connected in `America/New_York`; no events created by verification.
- Pricing: existing published Tampa version 1 matches the Pensacola/source baseline fingerprint
  `2026-10-25.engine-calibration-supportive-tax.v1.49705bdc08ec90b4`; each branch has an independent
  price book and owner edits to Tampa do not change Pensacola.
- Google Business Profile: not created (`not_created`); separate Tampa GBP is an external owner action
  once genuinely eligible and is not a website-booking prerequisite. Automatic review requests remain
  off; review URL is empty.

## How branch behavior works

- The saved branch row drives public capability in `src/lib/branches/registry.ts`; readiness in
  `src/lib/branches/settings.ts` evaluates real staffing via branch membership, an active manager/owner,
  a branch calendar binding, a saved origin, travel limit, hours, services, service area and a published
  branch price book. GBP verification is warning-only.
- The saved branch dispatch origin is authoritative for public booking, pricing/travel verification,
  manual booking and dispatch. Legacy `TRAVEL_ORIGIN` is a Pensacola-only fallback; Tampa never borrows it.
- Public availability, quote verification and checkout enforce the branch one-way travel limit; an
  over-limit address requires personal review instead of offering false online slots.
- Employees may belong to multiple branches. Public booking resources, manual booking, admin scheduling
  and dispatch use membership; cross-branch appointments block the same employee in both branches.
- Employee starting origins support branch default, documented personal address, alternate/temporary
  address with an optional date window, and prior appointment routing for later visits. Private address
  details are owner-only in admin/API responses and never exposed to customers.
- Public page activation is runtime-controlled by branch lifecycle (`live` + `active`): middleware flips
  robots/title/description/content, service-area and careers reveal Tampa, and sitemap gains the Tampa
  URL without a deployment. Setting lifecycle back to `paused` or services to `request_only` turns
  public booking back off; Pensacola is independent.

## Owner activation checklist (no deployment required)

1. **Staffing and dispatch:** add real Tampa employee(s) in Admin -> Employees; assign branches, workdays,
   hours, services, equipment, transport and onboarding. In Dispatch & Coverage configure Hayli and other
   employees' starting origin preference, documented personal address and optional alternate/temporary
   location. Dispatch recommendations require complete services/equipment/transport/origin setup.
2. **Branch settings:** Admin -> Branches & Launch -> Tampa Bay: review manager, contact, structured
   hours/holidays, approved ZIPs, travel limit and origin. Resolve every readiness blocker.
3. **Pricing:** review the existing Tampa version in Pricing & Estimator Control; edit/publish Tampa only
   if needed. Leave Pensacola untouched unless intentionally updating it.
4. **Google Business Profile (optional for website booking):** after genuinely eligible, create/verify the
   separate Tampa Bay profile externally; record GBP status, identifier, Maps URL and review URL in Branch
   settings. Never use a virtual office or borrowed address. Automatic review requests stay off.
5. **Activate:** set Tampa lifecycle to `live` and save. Readiness validates all hard requirements; public
   page becomes indexable, sitemap includes it, and approved Tampa addresses receive branch-aware
   estimates, real availability and checkout per saved service settings. Use `planning_crews = 0` while
   capacity must be real employees only.
6. **Operate safely:** set lifecycle `paused` or individual services `request_only` at any time to stop
   public online booking. Review the Travel limit (20 miles default from the Port Richey origin may exclude
   much of Hillsborough/Pinellas) and staffing before promising full three-county availability.

## Tax and commercial facts

- Florida 2026 and 2027 county surtax verified from official FDOR DR-15DSS/DR-15DSS 2027/TIP sources:
  Hillsborough 1.5%, Pasco 1%, Pinellas 1% (Escambia 1.5%, Santa Rosa 1%).
- Residential and STR cleaning remain non-taxable in Florida under current rules; commercial/church
  cleaning follow taxable/exemption rules. Cross-county ZIPs fail closed for review until the confirmed
  address county is known. Rates verify through 2027 and fail closed after 2027-12-31.
- Commercial/church Tampa work remains proposal -> signed agreement -> owner-issued invoice payment
  link; commercial public checkout remains disabled by owner policy. No separate Stripe account.

## Owner/accountant confirmations still recommended

- Confirm Florida business-tax registration/local requirements, insurance coverage for Tampa work and
  agreements/scope before activating public Tampa bookings.
- Confirm actual staffing, equipment, transport, backup coverage and practical travel limit.
- Approve Tampa GBP creation/verification when eligible.

## Not claimed

No Tampa live booking capability, GBP, review URL, second employee, service revenue, local phone, or
legal/tax registration is implied by the prelaunch deployment. Verification created no customer,
charge, booking, signature, message, calendar event or review request.
