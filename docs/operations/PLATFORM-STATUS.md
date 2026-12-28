# Platform status register

The **single authoritative place for current external-platform status**. Update it only from
owner confirmation or direct external verification, and date every change. Never convert an
owner-reported setting into a code-verified fact. Historical records stay historical.

Last reviewed: **2026-12-27/28** (Tampa Bay final production activation).
See the release evidence at `docs/verification/2026-12-27-TAMPA-BAY-FINAL-ACTIVATION.md` and the updated
owner guide at `docs/operations/TAMPA-BAY-LAUNCH.md`. Historical release evidence remains at
`docs/verification/2026-12-27-MOBILE-ADMIN-OVERHAUL.md`,
`docs/verification/2026-12-27-TAMPA-OPERATIONAL-LAUNCH-CHECKLIST.md`,
`docs/verification/2026-12-27-TAMPA-BAY-EXPANSION.md`, `docs/verification/2026-12-27-PRODUCTION-ACTIVATION.md`,
and `docs/verification/2026-12-27-TAMPA-BAY-IMPLEMENTATION-TRACKER.md`.

**2026-12-27/28 Tampa Bay final production activation - LIVE:** application code **`8789fa8`** is live on
`main` and `production-safe` through automated Cloudflare Pages Git deployment
**`cdd0bd47-570f-4dc6-b99f-27cf4e43122a`** (Active, branch `main`, source `8789fa8`). Pre-migration
encrypted backup run **`52212997951`** succeeded (`sparkling-standard-backup-2026-12-28T02-56-20-complete.ssbk`,
291 files, 15,242,036 bytes, SHA-256 `17904fadf62d8fc587a5a298602965763ffaca50c7238cdb9cf1d808d303a7c2`,
R2 + OneDrive verified, isolated restore 152 tables / 92 migrations); production D1 migration run
**`52214453662`** applied migration 0093 → **93 migrations, 153 tables, 0 foreign-key violations** with
business counts preserved. Tampa Bay is **live/active**: public `/locations/tampa-bay/` is 200
`index, follow` in the sitemap, `/service-area/` and `/careers/` show Tampa, Tampa pricing version 1
matches the baseline fingerprint and returns 200, Tampa calendar is connected in `America/New_York`,
and checkout readiness is live with all payment checks true. Service-area county/ZIP eligibility (127
ZCTAs in Pasco/Pinellas/Hillsborough) replaces the hard 20-mile Tampa rejection; travel is advisory
with editable 25-mile warning / 50-mile elevated thresholds (Pensacola retains its 45-mile blocking
policy). When staffing/capacity cannot confirm a slot, customers can submit a preferred date/window as
a pending-assignment request (no hold, no appointment, no payment collected); management confirms,
proposes, reschedules or declines in existing workflows, with deduplicated urgent/critical operational
alerts, acknowledgement/resolution, direct admin links and scheduled escalation for upcoming
unresolved appointments. GBP recorded as `prepared` with supplied share link
`https://share.google/SENvgzIz7X3eXf5mS`, canonical Maps URL, Place ID `ChIJi_Vpj_skGSsRgFv1McDwZ8g`
and review URL `https://g.page/r/CYBb9THA8GfIEBM/review`; automatic review sending remains off; GBP
verification was not established from the public listing and does not block booking. Validation:
`astro check` 0 errors, 45 pages / 2,854 links validate, unit **1,422 tests (1,421 pass, 1 pre-existing
skip)**, browser **324/324**, Firefox/WebKit **2/2**, smoke 21 pages, perf budget 9 checks, migration
rehearsal 39 checks, source integrity and factual audit pass. No live charge, refund, booking, hold,
signature, customer message or calendar event was created by verification. Remaining owner actions:
complete Hayli's Dispatch & Coverage profile (not required for booking), add real Tampa employee(s)
for additional capacity, verify/update GBP when eligible. Evidence:
`docs/verification/2026-12-27-TAMPA-BAY-FINAL-ACTIVATION.md`.

**2026-12-27 mobile administration overhaul release - deployed via GitHub → Cloudflare Pages:** application code
**`f950740`** (includes mobile overhaul `fce0014`, dispatch team roster fix, and Cloudflare Node fix `2c77c91`)
is live on `main` and `production-safe` through Git-triggered Cloudflare Pages production deployment
**`caf2876d-e011-4c06-95d0-0a3e55e9449f`** (and preceding verified Git deployment
**`6e022cf9-2761-4839-8438-8509a7887e7c`** for `2c77c91`). The Git-build root cause was fixed: `.node-version`
had pinned Node `22.16.0`, but Astro `7.5.3` requires `>=22.23.4`; `.node-version`, `package.json` engines
and lockfile metadata now require `22.23.4`, and Cloudflare build logs confirm `nodejs@22.23.4` + successful
Git builds. No manual direct upload is needed for `main` pushes. The admin console now renders usable mobile
record cards and working forms across all
26 destinations and secondary workspaces: fixed late CSS max-height table clipping/overlaps, long-value
wrapping, document tab wrapping, job-action selects, 44px mobile touch targets and 16px mobile inputs,
compact 24px form checkboxes (also eliminating the 1024px Branch settings overflow), in-flow action menus,
viewport-contained confirmation/calendar/job/charge/packet dialogs (full-screen complex workflows), branch
ZIP scroll panel, stacked timekeeping forms and mobile document-editor sizing. Desktop table/sidebar layouts
remain preserved and verified at 1024/1280/1440px. Validation: `astro check` 0 errors, build/validate 45 pages
and 2,854 links, unit **1,414 (1,413 pass, 1 pre-existing skip)**, browser **323/323**, Firefox/WebKit
cross-browser **2/2**, mobile overhaul audit at 320/360/375/390/414/430/768/1024/1280/1440 with populated
long-value records, source integrity and factual audit pass. Live `/admin/` 320/390/1440px returns 200 with
no overflow; served `admin.B80HZ80o.css` matches local build SHA-256
`0383143ece99f69b907caa20e7efdf15d5357762d4c5a93f0836a16f10ad54c2`. No database migration or customer data,
charge, booking, message or calendar mutation occurred. Before/after mobile screenshots are in
`C:\Users\thoma\Downloads\Sparkling-Standard-Tampa-Bay-Launch-2026-12-27\mobile-admin-screenshots\`.
Evidence: `docs/verification/2026-12-27-MOBILE-ADMIN-OVERHAUL.md`.

**2026-12-27 Tampa Bay multi-location release - superseded live source by `fce0014`:** application code **`5f655f0`** is live
on `main` and `production-safe` in Cloudflare Pages production deployment
**`1ca957ee-434a-40cb-8ae5-5ae3d592ca82`** (direct upload after the Git-triggered Pages build
failed at the Cloudflare platform stage). Production D1 was backed up first via successful run
`52145106747` (archive `sparkling-standard-backup-2026-12-27T17-29-24-complete.ssbk`, 291 files,
15,235,970 bytes, SHA-256 `435877834fe7a04eb46e7131d5a236f50f45ccb96633073e75774a613e5f41cf`,
R2/OneDrive verified, isolated restore 151 tables/91 migrations) and migrated by run
`52145331309`: **92 migrations, 153 tables, 0 foreign-key violations**. Adds `branch_tampa`
operating configuration (private verified Ridge Road & US Highway 19, Port Richey, FL 34668 origin;
manager; hours/holidays; 132 ZCTAs; 20-mile editable travel limit; planning crews 0), Hayli shared
Tampa membership, employee multi-branch assignments and personal/alternate/temporary starting
origins, branch-scoped travel/booking/scheduling/dispatch/payroll, branch-independent pricing,
2026–2027 Tampa county tax rates with split-ZIP fail-closed behavior, and a launch-ready Tampa
page that toggles from prelaunch noindex to live indexable/sitemap at owner activation without a
rebuild. Production booking-status verifies Tampa calendar **Sparkling Standard - Tampa Bookings**
connected in America/New_York with one real bookable anchor and no fabricated planning capacity;
Pensacola remains live on America/Chicago with planning crews 2. Tampa remains **setup/inactive**,
prelaunch noindex, `/api/availability` returns `branch_not_bookable` and `/api/pricing` returns
404; service-area/careers remain Pensacola-only; no live charge, refund, booking, signature,
message, calendar event or customer-data mutation. Validation: `astro check` 0 errors, build 45
pages, validate 2,854 links, unit **1,414 tests (1,413 pass, 1 pre-existing skip)**, local browser
**316/316**, CI green on rerun, rehearsal 39/39 checks, source integrity and factual audit pass.
Owner action remains: add real Tampa staffing/capacity, configure dispatch profiles, optionally
adjust pricing/travel limit, enter any future Tampa GBP details, then activate the branch in Admin.
Evidence: `docs/verification/2026-12-27-TAMPA-BAY-EXPANSION.md`.

**2026-12-27 production activation release - superseded live source by `5f655f0`:** application code **`2dae0fd`** is live
on `main` and `production-safe` in Cloudflare Pages production deployment
**`c6c10a73-6a84-4728-a8ed-5094f97fb6ae`** (direct upload of the locally validated build after the
Git-triggered build deployment failed at the Cloudflare Pages stage). Follow-up docs/CI commit
`d065f2e` then auto-deployed through Git integration as Production deployment
**`8c42cabb-a080-41e5-a5b2-750737ed75e9`** with the same validated app asset; CI browser workflow
was split from cross-browser and one test-only pipeline POST wait was stabilized. Production D1 was backed up
first via successful run `52051744461` (archive `sparkling-standard-backup-2026-12-27T03-39-45-complete.ssbk`,
291 files, 15,189,971 bytes, SHA-256 `e47c076cac25f97d2acf93110536357ce8188c7bc0a453faa811d5278b0739e8`,
R2 + OneDrive verified, isolated restore passed) and then migrated by run `52052059007` from updated
`production-safe` source: **91 migrations**, 152 tables, 0 foreign-key violations; business counts
unchanged. Enabled production payment capabilities `PORTAL_BILLING_ENABLED=true`,
`ADMIN_STRIPE_PORTAL_ENABLED=true`, `ADMIN_STRIPE_REFUNDS_ENABLED=true` while preserving the four
existing Stripe gates; removed stale `ADMIN_SETUP_CODE`, `GIFT_ADMIN_SETUP_CODE`, `STRIPE_TEST_SECRET`.
Retired `/gift-admin/` with a noindex redirect to Finance (`/admin/?view=gift`), added refund/resend
parity to admin gifts, added three selectable manual review-request templates (automatic review
sending remains off), added explicit owner retention-policy approve/retire/draft controls (all 10
seeded policies remain draft; no records deleted), and updated readiness truth so vault/Turnstile
are reported as owner-deferred. `COMMERCIAL_CHECKOUT_ACTIVATED` remains intentionally false:
public commercial checkout is withdrawn by owner policy and commercial work uses proposal ->
signed agreement -> owner-issued invoice payment link. No live charge, refund, saved-card enrollment,
customer/review message, booking, signature or calendar event was created. Validation: `astro check`
0 errors, build 45 pages, validate 2,847 links/45 pages, unit **1,404 tests (1,403 pass, 1
pre-existing skip, 0 fail)**, browser **316/316**, migration rehearsal 39 checks, performance budget
9 checks, smoke 21 pages, audit 0 vulnerabilities. Evidence:
`docs/verification/2026-12-27-PRODUCTION-ACTIVATION.md`.

**2026-12-26 enterprise CRM completion release candidate - superseded by 2026-12-27 production activation:** branch
`production-safe` contains the modernization completion work on top of `59cf815` (production
baseline remains recorded source `5156a97` / deployment `2f2e495b-d34f-4985-b63b-6e97911e0de6`,
81 production migrations). Repository migrations are **91** (`0082`–`0091` unapplied to
production). Added: encrypted property-access vault with audited time-limited reveals and
historical scan/cleanup plan; CSP without inline script execution; `__Host-ss_ops` session cookie;
admin security-event history and session device labels; consent-gated first-party analytics and
funnel reporting; complete customer portal payments (Stripe-hosted saved-card enrollment, default
removal, authorization scope and automatic-payment consent); structured portal requests with admin
resolution queue; guided Customer 360 payment setup and plan-specific authorization generation/link
rotation; dedicated Customer 360 workspace, Today priority queue, compact pipeline cards with
opportunity drawer, expanded role-scoped global search; schedule day/week/month/list views,
crew-conflict flags and unified estimate-to-booking/recurring flow; employee job start/complete,
metadata-stripped before/after job photos and assigned-crew access reveal; report CSV exports,
drilldowns, alert escalation/ownership and owner readiness diagnostics; migration rehearsal
(`npm run migrations:rehearse`: 81 baseline + 10 pending, 39 checks pass); performance budget,
extended accessibility and Firefox/WebKit cross-browser coverage. Isolated mocked Stripe test-mode
simulation passes; live Stripe acceptance, production deployment/migrations and owner decisions
remain pending. No production data, customer message, charge, signature, calendar or worker was
mutated. Evidence: `docs/verification/2026-12-26-MIGRATION-REHEARSAL.md`,
`docs/verification/2026-12-26-SECURITY-GOVERNANCE-PAYMENT-COMPLETION.md`,
`docs/operations/ACCESS-VAULT-AND-HISTORICAL-CLEANUP.md`,
`docs/operations/STRIPE-TEST-MODE-ACCEPTANCE-RUNBOOK.md`,
`docs/operations/BACKUP-KEY-ESCROW-AND-RESTORE.md`.

**2026-12-01 performance correction and demonstration fail-safe - deployed:** application code
**`78b1309`** is live on `main` and `production-safe`. Demonstration authorization now fails closed
on expiry, revocation, D1 unavailability or owner deactivation; one-time exchange is atomic and exit
blocks in-flight tabs. Corrected synthetic workloads use monthly jobs � 12 � years and cover
600�90,000 appointments with realistic relationships. Actual month/day endpoint probes passed 50/50
and 100/100; migration 75 fixed the missing appointment booking-request index, reducing the 90,000-
appointment requests view from 39,174.80 ms to 15.20 ms in-process. Owner primary-contact selection
and correction are available. The approved synthetic lead/request were classified as test and the
pending request was closed without notification; executed documents were preserved. Evidence:
`docs/operations/PERFORMANCE-COMPLETION-MATRIX.md` and related operations assessments.
**2026-12-01 shared identity, review queue and owner demonstration - deployed:** application code
**`24d6d5e`** is live on `main` and `production-safe` in Cloudflare Pages production deployment
**`5e715b41-ea48-4337-93b1-9c14c5414047`**. Shared email/telephone matches are ambiguous unless a
unique exact contact combination identifies one customer; conflicting identifiers and conflicting
names are separated without historical access. Manual-approval restrictions create a deduplicated
daily review queue with audit and controlled resolution. Owner demonstration mode uses a
short-lived server session and simulated lead/hold/checkout/signing/payment path with no real
charges, gifts, promotions, capacity, calendar, executed agreements, messages, payroll or financial
records. Migration **73** applied after a verified D1 export. Isolated 50/100 concurrency passed;
synthetic admin overview remained ~2.3-2.9 ms median through 1,500 jobs/5 years. Evidence:
`docs/operations/PERFORMANCE-COMPLETION-MATRIX.md`,
`docs/audit/2026-12-01-SYNTHETIC-RECONCILIATION-PREVIEW.md`.
**2026-12-01 customer contact integrity and booking restrictions - deployed:** application code
**`c0c095b`** is live on `main` and `production-safe` in Cloudflare Pages production deployment
**`84e23af9-4810-45e2-979a-aef9e7399ccc`**. The reported checkout-to-signing phone/email
discrepancy was caused by signing packets reading an older customer contact instead of the current
booking payload; no telephone/email normalization removed the digits or period. New packets,
signing display, signer identity and executed-copy identity now use the transaction contact, with
contact snapshots that void unsigned packets when the contact changes. Customer matching no longer
merges shared telephones with different names; shared contacts are allowed without merging.
Owner **Restrictions** now blocks future online submissions by email, phone, precise address/unit
or customer, with temporary/permanent/manual-approval/online-prohibited types, expiration, release,
temporary override, branch scope, confirmation and audit. Migration **72** is applied after a
verified D1 export; production has 24 contacts preserved, 0 restrictions, 0 fresh foreign-key
violations. Unit **1,259** (1,258 pass, 1 pre-existing skip), browser **295/295**, `astro check`
0 errors, 41 pages and validation passed. Existing synthetic signed copies are preserved; no live
customer message, charge, booking, signature or record mutation was created by verification.
Evidence: `docs/verification/2026-12-01-CUSTOMER-CONTACT-INTEGRITY.md`.
**2026-12-01 recruitment acknowledgment and adversarial review - deployed:** application code
**`a4f15a4`** is live in Cloudflare Pages production deployment
**`1e1fbf13-3c38-43f0-a8cf-e618a65bded9`**. Website applications (including resumes) now send the
owner-approved branded acknowledgment after storage, record delivery outcomes and expose an owner
retry when delivery fails. Direct email to `hiring@sparkling-standard.com` is **not automated**
because no inbound mailbox integration exists; owner credentials/provider approval are required.
Adversarial review found no P0 financial/scheduling invariant failure; P2 items include the
non-distributed availability throttle, non-atomic duplicate-application check and admin browser
flake. Main CI `46545045910` green: unit **1,242** (1,241 pass, 1 skip), browser **295/295**;
production-safe browser flaked on the same admin test and received a test-only wait correction.
Evidence: `docs/verification/2026-12-01-ADVERSARIAL-RELIABILITY.md`.
**2026-11-30 monthly availability P0 correction - deployed:** application code **`39d064a`** is
live on `main` and `production-safe` in Cloudflare Pages production deployment
**`437463ad-5aef-443f-b40e-578f95263d4b`**. The December failure was a server/edge failure on the
month endpoint under repeated/concurrent use, not a hold or browser defect. Range loading,
formatting, single-flight caching, one automatic transient retry and a 31-day health probe were
added. Final CI `46536221962` / `46536228338` green; unit **1,238** (1,237 pass, 1 skip), browser
**295/295**. Live Chromium and Firefox sequential/concurrent sessions each showed 30 enabled
December days and selected Dec 2 at 7:00 AM. The GitHub deploy stage hit a Pages platform error;
the same verified build was uploaded with Wrangler. `production-safe` preview upload also hit a
Cloudflare internal error and remains a platform follow-up. Evidence:
`docs/verification/2026-11-30-MONTH-AVAILABILITY-INCIDENT.md`.

**2026-11-30 reliability release - deployed:** application code **`6831c39`** is live on `main`
and `production-safe` in Cloudflare Pages production deployment
**`848a6062-b204-4f8a-8139-d029dae51b50`** (branch `main`). It adds the customer-originated
recurring-plan planning-capacity correction, a token-protected two-hour booking-health workflow,
conservative capacity-vs-failure classification, endpoint-failure recording, and one controlled
test-notification action. CI `46353533641` and `46353543485` green; unit **1,236** (1,235 pass,
1 pre-existing skip), browser **294/294**. Live: health workflow active, authenticated probe
`healthy`, test notification provider-accepted for admin and owner (2/2, 0 failed). Owner inbox
acknowledgement is still required. Evidence:
`docs/verification/2026-11-30-BOOKING-RELIABILITY-HARDENING.md`. The final product audit is
`docs/audit/2026-11-30-FINAL-PRODUCT-AUDIT.md`.

**2026-11-30 corrections - these supersede any conflicting row below:**

- The P0 incident application code was **`c874fde`** (test-only follow-ups `81dced2`, `b8f194e`)
  on `main` and `production-safe`; the current production release is the `6831c39` reliability
  follow-up above. The P0 residential availability incident was caused by customer
  capacity depending solely on the active/bookable roster anchor; production had one real anchor.
  The fix adds the owner-authorized minimum of two planning crews without creating employee
  records, marks planning bookings staffing-pending, adds recoverable availability responses,
  operational alerts/email monitoring and a real readiness probe.
- Live verification: one real anchor crew, `planningCrews:2`, 31 available December days, a
  two-crew planning probe returning 31 slots, and a live browser selection of Dec 1 at 7:00 AM.
  CI `46331373439` and `46331370239` green. No migration and no checkout/payment/pricing/gift/
  agreement/schema change. Evidence:
  `docs/verification/2026-11-29-BOOKING-AVAILABILITY-INCIDENT.md`.
- Real staffing remains one bookable anchor; planning reservations require real crew assignment
  before service. Alert email routing was provider-accepted on 2026-11-30; owner inbox
  acknowledgement remains outstanding.

**2026-11-27 corrections - these supersede any conflicting row below:**

- Production application code is **`4206a28`** on `main` and `production-safe` (identical), live on
  2026-11-27. Public `/careers/` is Pensacola-only while Tampa is `setup`; the same page switches to
  the two-branch presentation from the `branches` table when Tampa is activated, without a rebuild.
  Tampa applications are rejected with `branch_unavailable` until the branch is `live` + `active`.
- Payment processing cost recovery is **not active** and no price/checkout behavior changed. The
  investigation and the owner-approval advertised-price alternative are in
  `docs/operations/PAYMENT-COST-RECOVERY.md`.
- A targeted local SEO audit is in `docs/seo/SEARCH-VISIBILITY-AUDIT-2026-11-27.md`. The Pensacola
  location page's duplicate old-brand schema was corrected, the page gained a sitewide footer link
  and high-intent titles gained accurate Pensacola wording. The authorized SEO release followed
  `4206a28` and is deployed with live verification recorded in the final closeout.
- Verified for the deployed release: unit **1,218** (1,217 pass, 1 pre-existing skip), browser
  **293/293**, `astro check` 0 errors, 41 pages, 2,676 links, smoke 21 pages; CI `46042742975` and
  `46042730795` green. Production remains at 70 migrations. No live charge, booking, customer email
  or career application was created.
- Tampa remains publicly OFF. Bing Places remains PENDING and is the direct owner-side blocker for
  Bing Maps visibility. The owner reports Google Search Console established with the sitemap
  processed (23 discovered URLs; 23 indexed, 12 excluded) and Bing Webmaster Tools established;
  GA4 recorded six Bing organic sessions. Query/coverage detail remains owner-side.

**2026-11-20 review:** bookings/careers release and closeout implementation pass.

**2026-11-21 corrections - these supersede any conflicting row below:**

- Production code is **`84379cb`** on `production-safe`; final Cloudflare Pages
  production deployment **`edc50a01`**. The live checkout repair was verified on
  deployment `3f6ded04`.
- **Live Pay Now checkout is repaired and production-verified.** The root cause
  was Stripe `parameter_unknown` for `customer_update[email]`; the invalid
  parameter was removed. A transient routing failure could also reject a
  verified quote, so Google routing now retries and MapMap is used as fallback.
  Failed attempts retain their generation so **Try Secure Payment Again** uses a
  fresh Stripe idempotency key. Evidence:
  `docs/verification/2026-11-21-CHECKOUT-RECOVERY.md`.
- Migrations `0044`–`0047` are applied; production D1 has **47 migrations**.
- Live: communications center, customer portal `/portal/`, retention registry and
  legal holds, document reminder controls, branch-filtered Data Control exports.
- `origin/main` remains behind `production-safe`; branch reconciliation still needs
  owner approval.
- Backup and document reminder Workers are implemented but staged until the owner
  supplies Resend and monitor secrets.
- Tampa remains publicly OFF. Dispatch remains analysis-only and paused.

**2026-11-20 corrections - these supersede any conflicting row below:**

- The release tip was `851a28b`; application code `e7f18c6` (bookings department
  email and secure careers applications).
- The staged closeout work described in `docs/implementation/MASTER-CLOSEOUT-STATUS.md`
  has since been released as above.

**2026-11-10 corrections - these supersede any conflicting row below:**

- The reconciliation application code was **`bc53f55`** (Cloudflare Pages deployment
  `7e7aa0d6-9756-4dca-b698-2f48a02baec5`). The final audit release follows on the same branch and
  adds the durable Stripe Customer link, executed-document owner email and the R2 photo-retention
  Worker.
- **`main`, `production-safe` and the local checkout are synchronized** on the reconciled tip.
- Estimate-form delivery readiness is now runtime-driven. The false
  "Request delivery is not connected on this preview build" warning is gone;
  `/api/lead-readiness` reports `ready:true` with owner email, D1, customer email and photo
  storage available.
- The prior live deployments `15128fd` and `875492a` were not GitHub commits. Their admin
  recurring-duration/calendar-sync delta was recovered and is preserved in source.
- **Google Calendar is connected and working again.** `/api/booking-status` reports
  `connected:true`, `eventReadOk:true`, `America/Chicago`; availability returns real slots. The
  earlier `auth_failed` coincided with the expired Google Workspace trial and recovered when the
  owner paid the subscription. Keep Workspace billing active; no credential rotation is required
  now.
- **`GOOGLE_CLIENT_SECRET` is stored as `plain_text` in Cloudflare.** It is visible to authorized
  project readers and appeared in the authorized deployment-audit API response. It is not present
  in public code, HTML or client bundles. Rotation is optional unless account access is shared or
  audit logs are retained beyond the authorized owner.
- **Final audit fixes:** public checkout now links/reuses a durable Stripe Customer; executed
  agreements queue and email the owner with the executed copy; a daily R2 photo-retention Worker is
  deployed and verified.
- **Estimator scrolling and checkout UX repair (2026-11-11):** application code **`4106d59`** is
  deployed in Cloudflare Pages production deployment `9ec1b492-0f02-401b-bc93-9af9e18d4151`; no migration was
  required. Address confirmation re-anchors to availability; step transitions target their
  headings with a guarded settled pass; the five-second reveal is framed once and does not replay.
  The final checkout has one combined **Apply Discounts & Gift Certificates** action, automatic
  best non-stackable offer selection, itemized saving/gift lines and a scroll back to the updated
  breakdown. Gift value remains payment tender after promotion and tax. THANKS75 remains active.
  `main` and `production-safe` are synchronized. See
  `docs/verification/2026-11-11-ESTIMATOR-SCROLL-CHECKOUT.md`.
- **Prior estimator refinements (2026-11-11):** application code **`99db643`** was deployed in
  Cloudflare Pages production deployment `bef7159b-f0bf-4daf-b651-13c4852e7008`; migration 0034
  added promotion scope and THANKS75 remained active. Gift certificates accept gift-only
  promotions; cleaning promotions cannot discount gifts. See
  `docs/verification/2026-11-11-ESTIMATOR-PROMOTIONS-REFINEMENTS.md`,
  `docs/verification/2026-11-10-FINAL-AUDIT.md` and
  `docs/verification/2026-11-10-ADMIN-PROMOTIONS-DATA.md`.

**2026-10-30 review:** owner access, five-condition estimator and recovery release.

**2026-10-30 corrections — these supersede any conflicting row below:**

- Production release is **`d36b478`** (deployment `7276be87-29eb-43f2-91be-add286f62c05`).
- The **employee portal** is live at `/employee/` (noindex) with clock/break/meal actions, GPS
  verification, a server-enforced three-day assigned-job window and manager timekeeping tools.
- **Booking request management** supports opening legacy requests, customer association, duplicate
  warnings, confirm/propose/decline/reschedule/cancel and branded customer emails.
- **Gift administration** shows the full ledger detail and supports invoice-linked partial
  redemption. The R2 ledger remains authoritative.
- **Stripe sandbox:** 23/23 real test-mode checks passed. No live money moved. A completed real gift
  Checkout/webhook remains unverified.
- The **Google Calendar write** lifecycle remains unverified (owner token not available locally).
- Booking confirmation mode is **`auto_confirm`** with `autoConfirmAllowed: true`; only a complete
  paid booking that passes every server check confirms automatically. The older "owner approval /
  auto-confirm disabled" rows are historical.
- The operations admin is deployed at `/admin/` with self-service **Forgot Password?**, 8-character
  plus one-special-character password rules, optional TOTP MFA, and server-enforced roles.
- Stripe administrative charging and refunds remain **disabled** behind server gates. A test-mode
  sandbox run is still outstanding because no test-mode key is available locally.
- Google Calendar reads, availability and holds are verified. The live **write** lifecycle still
  needs one owner-run `scripts/booking-live-test.mjs` execution.

**Release status:** production serves GitHub `main`. Gift certificates are **live for public
purchase**, including custom amounts, recipient delivery and valid-from activation. A complete paid
booking confirms automatically only when the payment, authoritative quote, bound hold, address,
required photos, requested time and resource availability all verify. Anything unresolved remains
pending with the specific outstanding requirement. Pay Now remains limited to verified exact
quotes. No live card charge, live Stripe refund or live gift purchase has been performed.

**Customer photos are live:** production `/api/photo-upload` reports `enabled:true`; the private R2
bucket, `PHOTOS_BUCKET` binding and `PHOTO_OWNER_TOKEN` are active. Real JPEG and converted iPhone
HEIC uploads stored successfully, and `/api/lead` returned `photoDelivery:"attached"` after Resend
accepted owner emails with real MIME attachments. The owner confirmed actual customer-photo
attachments are reaching the business inbox (2026-10-25); provider acceptance and inbox receipt are
now both recorded.

**GTM/GA4:** the owner reports Version 5 published (20 tags, 19 triggers, 13 variables). Earlier
Version 3 receipt of page views, `estimate_start` and the three inquiry events was verified; live
receipt of the newer church/promotion events still needs DebugView/Realtime confirmation.

Status vocabulary:

- **live (verified)** — externally verified working.
- **owner-confirmed** — the owner reports it set up; not independently verified from the repo.
- **pending owner** — action required from the owner.
- **not started** — no setup exists yet.
- **configured, unverified** — code/config exists but the live service is not tested.

| Platform | Status | Evidence / notes | Owner action | Documentation |
| --- | --- | --- | --- | --- |
| GitHub repository | **live (verified)** | `Sparkling-Standard-Cleaning-Co/Sparkling-Standard-Cleaning`, `main` pushed; SHA verified against local HEAD | None | `docs/deployment/DEPLOYMENT.md` |
| Cloudflare account | **owner-confirmed** | Dedicated account for this business; separate from any other company | None | `docs/deployment/DEPLOYMENT.md` |
| Cloudflare DNS for the domain | **owner-confirmed** | Domain active on Cloudflare nameservers (owner screenshots, Oct 2026) | None | `docs/deployment/DEPLOYMENT.md` |
| Cloudflare Pages project | **live (verified)** | `sparkling-standard-cleaning` is Git-connected: every `main` push produces a Cloudflare Pages deployment; custom domain serving. Production commit at the start of the 2026-10-02 review was `1287a763` (owner-stated) | None | `docs/deployment/DEPLOYMENT.md` |
| Production website | **live (verified)** | `https://sparkling-standard.com` — 27 built pages served; current release routes and payment-success utility page return 200; mobile-throttled LCP 1.26–1.65 s, CLS ≤ 0.038; axe 0 violations (2026-10-01 baseline) | None | `docs/verification/VERIFICATION.md` |
| Production release (deployed) | **live - `fcbbd98`** | Initiative 6.9 Pay Now/booking/gift code and Initiative 6.10 social activation; Cloudflare deployment `6afb9c46-d22b-47cc-b8e9-620127a5154e`; GitHub `validate`, `browser` and Cloudflare checks passed. Google Calendar booking is active in owner-approval mode; gift sales remain disabled. | Add real jobs to the calendar and run one owner-confirmation test; approve gift denominations | `docs/verification/VERIFICATION.md`, `docs/operations/GOOGLE-CALENDAR-SETUP.md` |
| Indexing status | **live — owner-approved** | Owner explicitly approves public search-engine indexing (2026-10-01). `robots.txt` = `Allow: /` + sitemap; every page meta robots = `index, follow`; `PUBLIC_PREVIEW_MODE` is NOT set | Maintain. Never introduce noindex/disallow, and never enable indexing on intentionally excluded utility pages | `docs/deployment/DEPLOYMENT.md` §11 |
| Domain registration | **owner-confirmed** | Registered via Squarespace following Google Workspace purchase | None | — |
| Google Workspace email | **owner-confirmed** | `owner@sparkling-standard.com` operational; MX/SPF/DKIM imported. Do **not** modify or enable Email Routing | None | `docs/deployment/DEPLOYMENT.md` |
| Web3Forms | **live (verified)** | 2026-10-01: public key present in the deployed bundle; `/api/lead` returns `200 {"ok":true}`; one marked test per funnel (residential, estimate, commercial, STR) accepted by the provider — **all four arrived in the owner inbox (owner-confirmed)**. Lead delivery is operational. **Re-verified 2026-10-08** by the controlled live estimate test: `200` with `verification.status: verified`, `travel_verified: true`, `travel_method: route`, `config_match: match` | Maintain; re-test after any form change | `docs/verification/VERIFICATION.md` |
| Resend (customer confirmation email) | **live (deployed) — controlled live test passed; inbox delivery owner-side** | Owner setup complete (2026-10-08): `RESEND_API_KEY` set in Cloudflare and `sparkling-standard.com` verified in Resend. Deployed with `c8a9723` (+ `f92719c`); the controlled production live test submitted a clearly marked request through the estimate wizard — submission accepted (`200`, server-verified quote), the customer-email send path exercised exactly once, no duplicate send, no console/page errors, thank-you summary and analytics events all correct. **Not yet claimed: inbox delivery** — the owner notification and the customer confirmation were both addressed to the owner inbox and their arrival must be confirmed by the owner (not verifiable from the repository) | Confirm the two emails arrived and check the Resend dashboard; report any failure | `docs/operations/CUSTOMER-CONFIRMATION-EMAIL.md`, `docs/deployment/DEPLOYMENT.md` §4a |
| Stripe | **live mode configured; checkout unverified** | Production `GET /api/estimate-checkout` returns `enabled:true`, `mode:"live"` with key, webhook secret/endpoint, notifier, ledger and mode checks true. No live card charge, Stripe test-mode purchase or webhook receipt has been performed in Initiative 6.9. | Owner-authorized Stripe test-mode checkout or controlled live test; verify paid webhook and owner notice | `docs/operations/ESTIMATE-PAYMENTS.md`, `docs/launch/OWNER-INPUT-REQUIRED.md` P1-P4 |
| Google Calendar booking | **live - owner approval** | Connected to **Sparkling Standard - Bookings** in America/Chicago; all five secrets present, OAuth/event-read healthy. Real availability and R2 holds are active; submitted reservations become durable pending owner-review requests after the 20-minute hold expires (non-guaranteed, not capacity-blocking). Confirmation revalidates the slot and detects existing Sparkling events. Live confirmation/cancellation still requires the private owner token; calendar currently has zero jobs. | Add real jobs; run one token-authenticated confirmation/cancel test | docs/operations/GOOGLE-CALENDAR-SETUP.md, docs/operations/BOOKING-ARCHITECTURE.md |
| Gift certificates | **deployed in `7bb91ff`; sales disabled** | Approved values `$50/$100/$150/$200` and custom `$25–$500` are configured; purchase UI, email validation, immediate delivery, valid-from activation at 12:00 AM America/Chicago, idempotent issuance, partial redemption, summary metrics and Hayli-only gift admin are live in the release. Admin enrollment uses the Workers-compatible PBKDF2 cost (100,000 iterations; see GIFT-CERTIFICATES.md for the OWASP gap and migration plan). Unused-certificate Stripe refunds and voids are implemented with a durable adjustment ledger but no live refund has been tested; customer gift-credit application at cleaning checkout remains a gap. No live Stripe purchase/issuance/redemption; public page remains request-mode. | Owner enrollment succeeded 2026-10-28 and `/api/gift-auth` reports `configured:true`. Owner: verify the backup email and complete one recovery test; final legal review of gift terms; Stripe test-mode purchase; verify issuance, immediate delivery, valid-from gate and partial redemption | `docs/operations/GIFT-CERTIFICATES.md`, `docs/operations/R2-STORAGE-AND-BACKUP.md` |
| GTM / GA4 | **owner-reported Version 5 published (2026-10-25); receipt verification incomplete** | Container `GTM-KSQ26HMG` loads exactly once and only after explicit analytics consent. The owner reports **Version 5** with 20 tags (one Google tag + 19 event tags), 19 triggers and 13 variables, including the church and promotion events. Earlier Version 3 receipt of page views, `estimate_start` and the three inquiry events was owner-confirmed. The new church/promotion event receipt is **not fully proven** in GA4 yet; verify in DebugView/Realtime | Do not reimport the old container or add a second Google tag; verify live event receipt for the new events; optionally add an internal-traffic filter | `docs/analytics/ANALYTICS-SETUP.md`, `docs/analytics/GTM-CONTAINER-SETUP.md` |
| Umami | **deferred by owner (2026-10-21)** | Not adding Umami; GA4/GTM remains the analytics stack. | None | `docs/analytics/ANALYTICS-SETUP.md` |
| Google Business Profile | **verified — profile + review links captured (owner-supplied 2026-10-08)** | The profile is verified by Google and publicly visible. The exact public profile URL is configured in `business.socials.googleProfile` / `business.reviews.profileUrl`; the exact "Ask for reviews" link is configured in `business.reviews.submissionUrl` (`https://g.page/r/CXAcv1Pp7OI2ECE/review`). Never modify, shorten or substitute them; the `/leave-review/` page is live | Paste the four tracked GBP links (`gbp_home`, `gbp_estimate`, `gbp_deep_clean`, `gbp_gift_post`); begin the weekly GBP rhythm and review requests (`docs/marketing/WEEKLY-EXECUTION-PLAYBOOK.md`) | `docs/marketing/PLATFORM-REGISTER.md`, `docs/marketing/LOCAL-AUTHORITY.md`, `docs/marketing/REVIEW-GROWTH-SYSTEM.md` |
| Bing Places | **pending owner** | No listing yet; imports from Google Business — **GBP is verified, so creation is unblocked** | Create/import from Google Business; use the tracked Bing Places link | `docs/marketing/PLATFORM-REGISTER.md` |
| Search Console / Bing | **owner-confirmed** | Google Search Console established; sitemap processed with 23 discovered URLs (23 indexed, 12 excluded). Bing Webmaster Tools established; GA4 recorded six Bing organic sessions. `sitemap-index.xml` (23 public URLs) + `robots.txt` verified reachable and correct from production. | Review the 12 intentional exclusions and the one discovered-not-indexed URL; confirm Bing sitemap/indexed count; create/claim Bing Places | `docs/operations/SEARCH-CONSOLE-SETUP.md`, `docs/seo/SEARCH-VISIBILITY-AUDIT-2026-11-27.md` |
| Social profiles (complete inventory) | **live - twelve profiles (owner-confirmed 2026-10-27)** | Twelve profiles render in Follow Us as logo-only circular buttons: Google Business Profile (verified) plus Facebook, Nextdoor, Instagram (`instagram.com/sparkling_standard_cleaning/`), TikTok, YouTube (`youtube.com/@sparklingstandardcleaning`), Pinterest, Rumble, Gab, Parler, Locals and X (`x.com/SparklnStandard`). The owner confirms the tracked UTM links are placed on the original eight; Instagram, YouTube and X account URLs are live but their UTM placements remain **prepared, not placement-confirmed**. Bing Places, Yelp, Threads, LinkedIn, Alignable and Reddit remain pending and never render | Confirm UTM placement on Instagram, YouTube and X; paste the tracked GBP links | `docs/marketing/PLATFORM-REGISTER.md`, `docs/marketing/SOCIAL-ACCOUNT-SETUP.md` |
| SMS (text messaging) | **live (owner-confirmed)** | `business.flags.smsEnabled=true`; owner confirmed the business number receives SMS and authorized text contact (2026-10-01) | Maintain; keep the CTAs behind the flag | `docs/launch/OWNER-INPUT-REQUIRED.md` #12 |
| Cloudflare Turnstile | **not started (optional)** | Forms rely on honeypot + timing until configured | Optional | `docs/deployment/DEPLOYMENT.md` §4 |
| Routing provider (Google Routes / Mapbox / MapMap) | **live (verified, production)** | MapMap adapter + address geocoding proxy are live on `main`: `/api/travel` returns `method: route, verified: true` and `/api/geocode` answers `suggest`/`resolve`/`reverse` (production-verified 2026-10-02, including a real reverse lookup from Molino coordinates). Private `TRAVEL_ORIGIN` and the key live only as Cloudflare environment secrets. Free tier refuses at quota — no charge risk. Census + straight-line/zone fallbacks remain | None (maintain quota awareness; 50,000 free calls/month, routing is Standard-class and refused at quota rather than billed) | `docs/operations/ESTIMATOR-LOCATION-ENGINE.md` |
| EIA fuel price feed | **not started (optional)** | Configured reference price used until an EIA key is set | Optional | `docs/operations/ESTIMATOR-CALIBRATION.md` |
| IndexNow | **live (configured 2026-10-21)** | Key file in `public/`; `scripts/indexnow.mjs` submits only new/changed/removed canonical sitemap URLs and records local state. Production submission verified after deployment. A successful request is not a guarantee of indexing | Run `npm run indexnow` after a production build; `npm run indexnow:dry` previews | `docs/operations/PLATFORM-STATUS.md` (IndexNow section) |
| Legal entity spelling/suffix | **owner-confirmed (2026-10-21); certificate archived privately** | Registered legal name **Sparkling Standard LLC**; public brand **Sparkling Standard**. Florida Articles certificate dated 2026-10-21 is filed in the private master legal archive. | Retail abbreviated-brand use/legal review remains with counsel | `docs/launch/OWNER-INPUT-REQUIRED.md` #6 |
| Insurance / bonding / licensing | **owner-confirmed; documentation pending** | Owner confirms general liability and workers' compensation active. Policy limits, dates, classifications, bonding and licensing evidence outstanding; no specific claims published | Supply certificates/policy evidence | `docs/launch/OWNER-INPUT-REQUIRED.md` #21/#22 |

## MapMap provider evaluation (2026-10-01) — now live on production

Public terms verified from `mapmap.ai/pricing`, `/terms`, `/docs/quickstart`, `/docs/api`:

- Free tier: **50,000 calls/month** after email verification; provisional key (1,000 calls / 72 h)
  needs **no card**; commercial use explicitly allowed; **no post-paid overage** — requests are
  refused (HTTP 402/429) when quota and prepaid credit are exhausted, so charges cannot occur.
- Endpoints fit our architecture: `GET /route/v1/{profile}/{lon,lat;lon,lat}` (OSRM-compatible:
  distance metres + duration seconds), `GET /geocode/suggest` (first 5,000/day unbilled; response
  is `{ suggestions: [...] }` with embedded `lat`/`lon`), `GET /geocode` (1 call each). Bearer
  auth (`Authorization: Bearer snk_…`). Rate limit 60 req/min. `/geocode/retrieve` requires a
  first-party index and is 501 on the hosted gateway today (see live verification below).
- Attribution required: "© OpenStreetMap contributors". Hosted calls are recorded in a
  de-identified demand log (coordinates coarsened to ~5 km cells); exclusion available on request.
- **Implementation on the branch:** `functions/api/travel.ts` supports `ROUTES_PROVIDER=mapmap`
  with duration + distance parsing and quota-failure fallback (mocked tests pass). The API key is
  a Cloudflare secret only; when only the key is configured the provider defaults to mapmap.
- **Resolved gaps:** U.S. routing coverage **is now verified live** for Pensacola → Cantonment,
  Pace and Atmore, and forward geocoding matches all four; the remaining caveat is that the
  vendor is early-stage with no free-tier SLA, so the Census Geocoder + straight-line/zone
  fallbacks stay as non-single-point-of-failure paths.
- Privacy: once activated, customer addresses/coordinates are necessarily sent to MapMap for
  routing; the privacy page must disclose this (done on the branch). The private operating origin
  remains a Cloudflare secret and is never exposed to the client, maps or responses.

**Live provider verification on branch `feat/estimator-location-config` (2026-10-01):** direct
gateway diagnosis (key state `verified`; `/health` 200) followed by re-verification through our
Pages Functions. Routing: HTTP 200 `code: Ok` for Pensacola → Cantonment (28.7 km / 22.7 min),
→ Pace (23.5 km / 17.8 min) and → Atmore (79.2 km / 56.2 min); `/api/travel` now returns
`method: route, verified: true`. Suggest: `/geocode/suggest` returns
`{ suggestions: [{ id, name, context, kind, lat, lon }] }` (5 rows per query, embedded
coordinates); a public Pensacola-centre `bias` puts the local result first. The earlier
"zero suggestions" was our proxy parsing Photon `features` instead of `suggestions`, and the
earlier "routing fallback" was a missing `ROUTES_PROVIDER` value — both are fixed on the branch.
`/geocode/retrieve` is **501 on this gateway** ("search-as-you-type is not enabled … needs
`SN_GEOCODE_DIR`"); the UI no longer depends on it and uses the suggestion's own coordinates.
Forward geocoding matches all four territory towns. No quota, credit or coverage blocker was
found, and no key or origin appeared in any response. `Suggest` free allowance: first 5,000/day
per identity; routing is Standard-class, refused at quota rather than billed.

## How to update this register

1. Change a row only when the owner confirms it or an external check proves it.
2. Update the "Last reviewed" date.
3. Put new owner actions in `docs/launch/OWNER-INPUT-REQUIRED.md`, not here; this register
   points to the checklist rather than duplicating it.
4. Do not record credentials, keys, customer data or the private operating coordinates here.

## IndexNow (2026-10-21)

- Public key file: `public/<key>.txt` (copied to the production root by the static build).
- `npm run indexnow` reads `dist/sitemap-0.xml`, hashes the built page for each canonical URL, and submits only new, changed or removed URLs to `https://api.indexnow.org/indexnow`.
- `npm run indexnow:dry` previews without submitting; `npm run indexnow:all` deliberately resubmits all canonical URLs.
- Local duplicate-suppression state lives in the git-ignored `indexnow-out/state.json`.
- A `200`/`202` response confirms the request was accepted; it does **not** guarantee indexing. Sitemap, robots, canonicals and Google Search Console remain the primary indexing controls.