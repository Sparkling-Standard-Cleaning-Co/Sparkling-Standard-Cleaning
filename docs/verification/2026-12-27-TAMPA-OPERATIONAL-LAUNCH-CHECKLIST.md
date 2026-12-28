# Tampa Bay Operational Launch Checklist — 2026-12-27

> **Superseded by final activation:** Tampa Bay is now live/active (`923c1b9` baseline → `8789fa8`
> release, Cloudflare production deployment `cdd0bd47-570f-4dc6-b99f-27cf4e43122a`, production D1
> 93 migrations). See `docs/verification/2026-12-27-TAMPA-BAY-FINAL-ACTIVATION.md`. The 20-mile hard
> limit was replaced by county/ZIP eligibility with editable advisory travel warning thresholds; the
> activation and booking-review changes below are historical pre-activation notes.

**Scope:** final safe configuration completion using owner-confirmed decisions; no fabricated employees, availability, records, payments or Pensacola changes.
**Verified production state:** all items below checked read-only or configured by migration `0092` and the deployed admin builds; no production customer or business record was mutated during verification.

## 1. Confirmed configuration already in production

| Requirement | Verified production state |
| --- | --- |
| Private Tampa dispatch reference point | `branch_tampa.address_line1 = 'Ridge Road & US Highway 19'`, city `Port Richey`, state `FL`, postal code `34668`; `origin_lat = 28.2804511`, `origin_lng = -82.7172131`; `origin_verified_at` set; `travel_limit_miles = 20`. Geocode resolver returned `US-19 & Ridge Rd, Port Richey, FL 34668, USA` (Pasco County). Private only — not published and not a GBP address. |
| Hayli employee + manager linkage | `branches.manager_admin_user_id` points to Hayli's existing active owner account `admin_72a1b121-95a6-4cc3-b7aa-195c2cfa36b4`; `team_hayli` remains active/bookable/solo/lead with workdays `0,1,2,3,4,5,6` and shift `07:00–19:00`; `team_member_branches` contains both `branch_pensacola` and `branch_tampa`. No duplicate admin or employee row; existing permissions/obligations untouched. |
| Tampa starting pricing | Published Tampa version 1 fingerprint `2026-10-25.engine-calibration-supportive-tax.v1.49705bdc08ec90b4` exactly matches the current Pensacola/source-baseline fingerprint from live `/api/pricing?branch=branch_pensacola`. Public Tampa pricing correctly returns 404 `branch_not_bookable` until activation. |
| Operating hours | `hours_json`: `workdayStart 07:00`, `workdayEnd 19:00`, all seven days; `timezone = America/New_York`; label `Seven days a week, 7:00 a.m. - 7:00 p.m.` |
| Tampa Google Calendar | Live `/api/booking-status?branch=tampa-bay`: `connected:true`, `calendar.name = "Sparkling Standard - Tampa Bookings"`, `timeZone = America/New_York`, expected match, `eventReadOk:true`, all Google OAuth/ID/token checks true. No missing authorization. `branch_tampa.calendar_id` is intentionally blank because the existing `GOOGLE_CALENDAR_ID_TAMPA` binding is the active source; a saved branch calendar ID can override it later. No calendar events were created. |
| Shared contact | `public_phone = (850) 426-8479`, `public_email = customer-service@sparkling-standard.com`, matching `business.ts`/email routing and the live Tampa page. |
| Employee-address dispatch origin | Deployed schema (`dispatch_origin_*`, `dispatch_alt_origin_*`, date window, preferred-origin, eligibility), owner-only admin fields and branch-aware availability/dispatch engines are operational and covered by tests. Production Hayli has no personal/alternate dispatch address recorded, so her starting origin falls back to the saved Tampa branch origin (Ridge/US-19). Enter her documented private address in the Employee Dispatch Profile only if she actually starts from it; otherwise choose Branch default or leave fallback. |
| Cloudflare Git deployment root cause | **Fixed.** Cloudflare build log showed `.node-version` pinned Node `22.16.0` while Astro `7.5.3` requires `>=22.23.4` (`Node.js v22.16.0 is not supported by Astro!`). `.node-version`, `package.json` engines and docs now pin/require `22.23.4`. Subsequent `main` pushes built and deployed through Cloudflare Git integration automatically (no manual upload needed). |

## 2. Exact public URLs for the Tampa Google Business Profile

- **Primary public Tampa location/booking URL (use as the GBP Website):**  
  **`https://sparkling-standard.com/locations/tampa-bay/`**
- Direct residential estimator URL (reached by the page CTA after activation):  
  `https://sparkling-standard.com/estimate/residential/`

The Tampa page becomes indexable and enters the sitemap automatically when the branch lifecycle is set to `live`; the estimator resolves the Tampa branch from the confirmed service address. No separate Tampa estimator route exists.

## 3. Exact steps to enter Tampa GBP identifiers and review URL

1. Sign in to Admin, open **Settings → Branches & Launch**, choose **Tampa Bay - setup** in the Branch selector.
2. In **Public contact & profile**:
   - **Google Business Profile status:** choose `Eligibility review`, `Prepared`, `Submitted`, or `Verified` only as the profile's real state justifies. Keep `Not created` until a profile exists. `Verified` is only for a Google-verified profile.
   - **Google Business Profile identifier:** paste the profile/place identifier from Google (for example the Place ID or the profile identifier Google exposes for the listing; maximum 200 characters). Do not use an internal branch ID.
   - **Google Business Profile URL:** paste the public Google Business Profile profile URL beginning `https://`.
   - **Google Maps URL:** paste the public Google Maps share URL for the listing beginning `https://`.
   - **Google review link:** open the Google Business Profile **Ask for reviews** / **Share review form**, copy the official review URL (`https://g.page/r/.../review` or the official `https://search.google.com/local/writereview?...` link), and paste it.
3. Click **Save branch setup**. Validation requires valid `https://` URLs; there is no deployment or restart needed.
4. Leave **Enable automated review requests for this branch** unchecked. Review requests stay automatic-off/manual-only. Once a real review URL exists, eligible completed cleanings can be sent manually from **Sales & Marketing → Reviews**.
5. GBP verification is a readiness warning only, **not** a Tampa website-booking blocker.

## 4. Exact steps to register an additional employee, configure availability and activate Tampa scheduling

### A. Create the employee record

1. Open **Schedule → Dispatch & Coverage**, select the **Team Schedule** tab.
2. In the **Team** card, fill **Name** and **Email** under the Add team member form and click **Add team member**. This creates one active employee identity; it does not create a duplicate user account or affect Hayli/Pensacola.
3. Open **Team → Employees & Payroll**, locate the new employee in **Employee profiles**, and click **Open file**.
4. In the employee profile set **Primary branch**, check **Tampa Bay** under **Can be assigned to branches**, keep **Status = Active**, check **Bookable**, enter documented qualifications, rates and required onboarding/expiration details, then click **Save profile**.
5. If needed, record handbook acknowledgement and send/complete the onboarding agreement packet from the same employee file.

### B. Configure qualifications, availability and starting origin

1. Open **Schedule → Dispatch & Coverage → Team Schedule** (select the Tampa Bay dispatch branch at the top where applicable).
2. In the Team table, set the employee's **Qualification** (`Helper`, `Lead`, or `Solo-qualified`) and **Bookable** checkbox, then click **Save**. Solo-qualified or Lead is required for the employee to anchor independent public booking capacity; Helper alone cannot create a new independent slot.
3. In **Employee Dispatch Profile**, select the employee and enter only real, documented values:
   - **Approved service categories** and **Approved equipment**;
   - **Transportation**, **Can drive others**, **Vehicle seats**, **Can transport required equipment**, **Maximum weekly hours**, **Overtime approved**;
   - **Regular workdays**, **Regular shift start/end** (Tampa branch local time, Eastern);
   - **Preferred starting origin:** `Registered / documented employee address`, `Branch default dispatch origin`, or `Alternate / temporary starting location`;
   - **Eligible personal dispatch origin** as appropriate;
   - Registered/personal address via the private address autocomplete (never public), or alternate address with **Active from/through** dates;
   - Temporary unavailability using **Starts**, **Ends**, **Reason** and **Add time off**;
   - Click **Save dispatch profile**.
4. Optional date-specific overrides: open the employee file in **Team → Employees & Payroll → Employee profiles → Open file**, then use **Shifts and availability exceptions** (Date, Start, End, Available/Unavailable, Note) and click **Save shift**.
5. Never invent workdays, hours, addresses, qualifications, equipment or transport. Employee addresses remain private/owner-only. Public scheduling uses actual employee memberships, workdays, shift windows, time off, branch hours (7:00–19:00 Eastern), service area and 20-mile initial travel limit; employee-address origins are used when configured.

### C. Activate Tampa public scheduling

1. Before activation, add real capacity and resolve all real staffing needs. With only Hayli, Tampa has one real bookable anchor and `planning_crews = 0`; no non-personnel capacity is fabricated.
2. Open **Settings → Branches & Launch**, select **Tampa Bay - setup**.
3. Review/confirm **Public contact**, **Hours label/Opens/Closes/Operating days**, **Service area**, **Travel limit (one-way miles)** (currently 20 from Ridge/US-19), **Operating origin & travel**, **Service availability**, and **Google review link**.
4. Check the **Branch readiness checklist** on the page. All blockers must be complete (GBP remains warning-only). Current production setup is ready for activation after owner staffing review; only Hayli exists as an active bookable Tampa employee at this moment.
5. Change **Lifecycle** to **Live**, click **Save branch setup**, and confirm **Advance to live**. The server re-validates staffing, manager, calendar, origin, travel limit, hours, contact, service area, services and published Tampa pricing; invalid activation fails closed.
6. Activation immediately enables the live Tampa page/indexing, sitemap entry, approved-address estimator/availability/payment for published service modes, and the branch calendar. No code deployment is required.
7. To pause or stop public booking at any time, set lifecycle **Paused** or service modes to **Request only**, then save. Pensacola is independent.
8. After activation, test one controlled address/estimate and verify the Tampa calendar/notifications before broad promotion. Do not use a real customer/test charge unless you intentionally choose to do so.

## 5. What still prevents Tampa from accepting legitimate bookings right now

1. **Branch is intentionally inactive/setup** — `/api/availability`, `/api/availability-month`, `/api/pricing?branch=branch_tampa` and checkout all fail closed with `branch_not_bookable`; set lifecycle **Live** in Branches & Launch after staffing review.
2. **Staffing/capacity is thin** — only Hayli's existing active/bookable identity is assigned to Tampa. `planning_crews = 0` means no fallback capacity; large/multi-cleaner jobs cannot be staffed by one Solo anchor and may return no slots. Add real employee(s), assign Tampa membership, mark each real Lead/Solo capability, and configure actual availability.
3. **20-mile initial travel limit from Port Richey** — addresses beyond 20 verified road miles (including much of Hillsborough and Pinellas) are withheld from online booking and routed to personal review. Decide whether to adjust **Travel limit** deliberately; do not raise it beyond genuine capacity.
4. **Hayli's dispatch profile is not yet populated** — services/equipment/transport are empty/unknown and no personal/alternate address is saved. Public booking currently uses the branch reference origin as fallback; automatic dispatch recommendations stay blocked until owner enters real qualifications/equipment/transport and, if applicable, private starting address. This does not by itself prevent public booking or payment availability.
5. **GBP and review link** — Tampa profile is `not_created` and `review_url` is blank. This is not a website-booking blocker and automatic reviews are off; enter them when genuinely available.
6. **Owner policy/legal confirmations** — confirm Tampa insurance/licensing/business-tax readiness and local service scope before activation. Commercial and church cleaning intentionally remain proposal-based; public commercial checkout is disabled by policy.
7. No missing calendar authorization, missing pricing baseline, missing phone/email, missing hours/timezone or Cloudflare deployment defect remains.

## 6. Admin-only launch checklist for the owner

- [ ] Add/verify real Tampa employee(s) in **Schedule → Dispatch & Coverage → Team Schedule → Team**, then assign **Tampa Bay** membership and Active/Bookable in **Team → Employees & Payroll**.
- [ ] Configure each Tampa employee's Lead/Solo qualification, services, equipment, transport, regular workdays/shift, time off and preferred/registered/alternate starting origin. Never invent availability or addresses.
- [ ] Review **Settings → Branches & Launch → Tampa Bay**: manager (Hayli), contact `(850) 426-8479` / `customer-service@sparkling-standard.com`, hours 7:00–19:00, timezone `America/New_York`, origin Ridge Road & US-19 Port Richey, travel limit 20 (or your deliberate revised limit), services and white-glove readiness checklist.
- [ ] Confirm Tampa pricing still matches the Pensacola baseline or deliberately publish an edited Tampa version in **Settings → Pricing & Estimator Control**.
- [ ] Create/verify the separate Tampa Google Business Profile externally; enter status, identifier, profile URL, Maps URL and official review link in Branches & Launch; keep automatic reviews off.
- [ ] When real staff/capacity exists, set Tampa **Lifecycle = Live** and save/confirm. Use `https://sparkling-standard.com/locations/tampa-bay/` as the GBP Website URL.
- [ ] Place one controlled check of the live Tampa page, estimate/availability flow and Tampa calendar/notifications; then begin taking real bookings.
