# Tampa Bay Operational Readiness Assessment and Owner Questionnaire

> **Historical pre-implementation assessment (superseded for implementation status):** the
> code-level multi-location gaps identified below were implemented and deployed in source
> `5f655f0` / production deployment `1ca957ee-434a-40cb-8ae5-5ae3d592ca82`. Tampa remains
> intentionally `setup`/inactive until the owner supplies real staffing/capacity and activates it.
> Current state and owner steps: `docs/operations/TAMPA-BAY-LAUNCH.md` and
> `docs/verification/2026-12-27-TAMPA-BAY-EXPANSION.md`.

**Assessment date:** 2026-12-27 (Pacific/Washington input, UTC 2026-12-27)
**Scope:** `branch_tampa` in the single Sparkling Standard operations platform
**Method:** Read-only inspection of current repository code/configuration and production D1 state; no Tampa record, price, lifecycle state, calendar, GBP, customer or transaction was created or changed.

## 1. Executive determination

**Tampa Bay is NOT production-ready for public booking, public pricing, online payment or fulfillment.** It is correctly held in an intentional prelaunch state: `branch_tampa` is `inactive` / lifecycle `setup`, publicly visible only as a noindex inquiry page, with booking, payment, estimates and fulfillment disabled by code and server readiness gates.

This is not a deployment defect in the 2026-12-27 release. It reflects unresolved business decisions and code gates that must be completed deliberately before launch. No public Tampa launch date, price, phone, origin, staff count or Google profile should be claimed until the owner decisions and work below are complete.

## 2. Verified current state (production + code)

| Area | Verified state | Readiness |
| --- | --- | --- |
| Branch record | `branch_tampa`: status `inactive`, lifecycle `setup`; public name `Tampa Bay`; slug `tampa-bay` | Prelaunch only |
| Public page | `/locations/tampa-bay/` exists as an interest/inquiry page, `noindex, nofollow`; not in sitemap | Inquiry-only |
| Public phone | Empty in production branch record and base branch config | **Blocked** for public launch |
| Public email | `customer-service@sparkling-standard.com` | Existing shared inbox |
| Approved service geography | Pasco, Pinellas and Hillsborough Counties, FL; 132-Census-ZCTA registry; default branch config limit 20 miles one-way | Geography defined; origin/eligibility incomplete |
| Saved operating origin | None (`origin_lat`/`origin_lng` unset); saved travel limit null; public travel uses a single global `TRAVEL_ORIGIN` environment value | **Blocked** |
| Calendar | Environment secret `GOOGLE_CALENDAR_ID_TAMPA` exists; database branch calendar is empty in production; no verified Tampa appointment flow | **Blocked** until origin/staffing/calendar verified |
| Pricing | One internal `pricing_versions` row exists for `branch_tampa` seeded from the Pensacola/source baseline; no approved Tampa market price book | **Blocked** pending owner/accountant review |
| Static capability flags | `src/config/branches.ts` sets Tampa `pricingConfigured`, `publicEstimates`, `scheduling`, `payments`, `fulfillmentVerified` and `googleProfileVerified` to false; public services are `request_only`/`disabled` | **Blocked** — server readiness cannot pass yet |
| Public commercial/church checkout | Withdrawn by owner policy globally. Tampa commercial/church are personalized proposal requests only | Intentional product policy |
| Staffing / fulfillment | Production `team_members` for `branch_tampa`: **0**. Total active team in production: 1 (Pensacola) | **Blocked** |
| Tampa customers / leads | Production: **0** Tampa customers, **0** Tampa leads | Clean prelaunch |
| Google Business Profile | `not_created`; no Tampa review URL; no separate local phone/address supplied | **Blocked** for local search/reviews |
| Payment operations | Platform-wide production payment capabilities are enabled (Stripe live mode readiness true; portal billing/admin portal/refunds enabled); Tampa branch public payments remain disabled | Code ready platform-wide; branch blocked |
| Tax | Existing tax engine is validated around Pensacola-area county table; Tampa county surtax/business-tax setup not yet approved | **Blocked** pending confirmation |
| Insurance/licensing | No evidence in repository of Tampa-specific insurance coverage, county/municipal business tax registration or licensing completion | **Blocked** pending owner/advisor confirmation |

## 3. Code-level gates and required implementation work

These are the concrete technical blockers if the owner approves a Tampa launch:

1. **Branch-aware travel origin.**
   - Current public routing, availability, checkout verification, lead travel and manual booking rely on one global `TRAVEL_ORIGIN` environment value. A single global origin cannot correctly price/schedule both Pensacola and Tampa.
   - Required: branch-specific operating origin (private configuration, never public markup) and server-side selection by resolved branch. Preserve Pensacola behavior, fail closed if a branch origin is missing, and keep origin coordinates out of client bundles and logs.
2. **Enable capabilities only through an owner-controlled, audited launch gate.**
   - `src/config/branches.ts` hard-codes Tampa's public estimate/scheduling/payment/fulfillment capabilities as false; `branchOperationalReadiness` reports those static blockers. Saving lifecycle settings alone cannot satisfy them.
   - Required: move capability activation behind an explicit server-owned readiness/launch decision with tests, after all owner approvals, and keep public booking/payment fail-closed until then.
3. **Tampa public estimator, scheduling and payment path.**
   - The shared four-engine routes and branch identity exist, but Tampa must be exercised end-to-end with a real Tampa origin, real service-area travel, branch calendar/timezone (`America/New_York`), pricing snapshot and payment verification.
   - Required: browser + server tests proving a Tampa address resolves to `branch_tampa`, uses Tampa pricing/origin/calendar, cannot accidentally route to Pensacola, and a Pensacola request cannot consume Tampa configuration.
4. **Fulfillment capacity and backup coverage.**
   - Production has no Tampa team members, equipment, transport, availability or dispatch origin.
   - Required: actual staffed capacity, manager/backup coverage, cleaning equipment/transport, weekly-hour rules, service radius and contingency plan before enabling public booking.
5. **Tampa calendar and notifications.**
   - Confirmed production `GOOGLE_CALENDAR_ID_TAMPA` exists, but saved branch calendar is empty and no Tampa booking/confirmation path is verified.
   - Required: verified Tampa calendar binding, event creation/cancellation, timezone checks and owner notification routing in a controlled test.
6. **Tampa pricing/tax configuration.**
   - The existing internal pricing row is a baseline copy, not a market-reviewed Tampa price book.
   - Required: owner/accountant approval of Tampa labor, travel time, parking/tolls, density, minimum job, overhead and margin; confirm current Florida county surtax treatment for commercial/church work and residential/STR exemption handling; then publish the Tampa version through the pricing control center without changing Pensacola.
7. **Contact and local trust surface.**
   - No public Tampa phone configured; no Google Business Profile.
   - Required: approved public contact number/arrangement, verified physical operating presence (no virtual office/borrowed address), service-area wording, insurance/licensing claims backed by evidence, and separate Tampa GBP eligibility decision. Do not migrate or pool Pensacola reviews.
8. **Branch lifecycle/SEO activation.**
   - Only after all above: activate branch lifecycle and public page indexability, update sitemap/SEO, and verify analytics/lead routing. Keep `/locations/tampa-bay/` noindex/inquiry-only until then.

## 4. Owner decisions required before Tampa work proceeds

Please answer the following. Short answers are sufficient; mark any item “not yet decided.”

### A. Authority, legal and risk
1. Confirm the legal entity for Tampa work (**Sparkling Standard LLC**) and whether any additional Florida fictitious-name/business-tax registration is required for Hillsborough, Pinellas or Pasco operations.
2. Has an insurance agent confirmed general liability/auto/workers-coverage for Tampa Bay work, including any client certificate requirements? Provide the confirmation date and any coverage limit/territory restrictions.
3. Has an accountant or tax advisor confirmed Florida commercial/church cleaning sales-tax registration and current county surtax obligations for the Tampa counties? (Residential and STR treatment remains as documented; do not assume the Pensacola rate table applies.)
4. What is the approved legal/customer intake wording for Tampa (proposal/estimate, cancellation, payment, service area, local contact)? Should existing customer agreements/terms be reused as-is until counsel says otherwise?

### B. Operating presence and service area
5. What is the **actual private operating origin** for Tampa crews (street address or verified coordinates)? When will it be ready for travel routing, dispatch and calendar setup? (This is never published.)
6. Confirm the launch geography: Pasco, Pinellas and Hillsborough Counties with the existing 20-mile one-way default limit, or a narrower initial zone/radius? Should any ZIPs be excluded?
7. What launch services are approved for Tampa and in what order: recurring residential, one-time/deep, move-in/move-out, STR turnovers, commercial proposals, church proposals? (Commercial/church remain proposal-only unless separately approved.)
8. What days/hours and response expectations will Tampa advertise? Confirm timezone display (`America/New_York` / Eastern) for customer communications and scheduling.

### C. Staffing and fulfillment
9. Who will manage Tampa day-to-day, and who is the backup manager when they are unavailable?
10. How many cleaners/crews will be hired and trained before public activation? What is the minimum launch crew count and maximum daily job capacity?
11. Confirm equipment, supplies, transportation, parking/toll handling, and backup coverage. Who provides them?
12. What is the “stop booking / pause Tampa” trigger if staffing or quality falls below plan?

### D. Pricing and payment
13. Should Tampa start from the Pensacola/source pricing baseline, or do you want a Tampa-specific price book? What changes are approved for labor, travel/parking/tolls, minimum job, overhead and target margin?
14. Which payment options should Tampa customers receive at launch (invoice payment links, cards, autopay/saved cards, gift certificates)? Do you approve the same financial controls and consent language already live platform-wide?
15. Confirm no live charge/refund test is needed for launch, or specify the controlled test window you authorize.

### E. Marketing, GBP and communications
16. What public Tampa phone number and contact arrangement should be published? (Do not invent a number.)
17. Do you want a separate Tampa Google Business Profile when a genuine staffed local presence exists? If yes, who will verify eligibility and manage it? If no, Tampa stays without GBP/local review solicitation.
18. What marketing channels/budget (including zero-added-cost channels) and launch date are approved? Should the Tampa page become indexable at launch or remain a noindex referral page initially?
19. Who owns Tampa lead follow-up, and what response-time promise (if any) may be published?

### F. Readiness sign-off
20. I approve entering implementation of branch-aware Tampa travel/scheduling/pricing **only after** items above are answered: ☐ Yes ☐ No ☐ Defer.
21. I authorize a controlled internal Tampa test with synthetic records before public launch: ☐ Yes ☐ No.
22. I authorize changing Tampa public lifecycle/indexing to live only after a verified readiness review: ☐ Yes ☐ No.

## 5. Recommended sequencing (only after answers)

1. **Decisions & professional confirmation:** legal/tax/insurance, origin, staffing plan, service list, pricing direction, contact, GBP decision.
2. **Targeted implementation:** branch-aware travel origin + capability/readiness gate + tests; update county tax/rate references as advised; configure private branch origin/calendar.
3. **Synthetic internal validation:** Tampa-only estimate/schedule/payment verification with synthetic records, no real customer messages or charges; verify separation from Pensacola.
4. **Staffing/operations readiness:** actual team, manager, equipment, transport, calendar, response and backup coverage.
5. **Owner acceptance:** review readiness diagnostics and generated evidence; approve lifecycle activation.
6. **Public launch:** activate branch, index page/sitemap only as approved, enable booking/payment, monitor availability, lead delivery and recurring worker.

## 6. Not claimed / not done

- No Tampa origin, phone number, price, labor rate, staff count, GBP URL, review link, local address, tax registration or insurance coverage was invented or activated.
- No Tampa customer, lead, booking, estimate, invoice, payment or calendar event was created during this assessment.
- No Tampa public page/indexing, pricing publication, payment capability or lifecycle status was changed.
