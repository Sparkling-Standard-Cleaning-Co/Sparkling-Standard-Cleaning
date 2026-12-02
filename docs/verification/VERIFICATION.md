# Verification status

## Packet preview layout and signing-request recovery - 2026-12-02

Application code **`a6a8974`** is live on `main` and `production-safe` in Cloudflare Pages
production deployment **`44679489-d79c-4be4-a2b1-90ad6a99f549`** (source `a6a8974`). CI
`46958089150` (`production-safe`) and `46959661805` (`main`) are green with browser **302/302**.
Live verification confirms the served admin asset
`/_astro/index.astro_astro_type_script_index_0_lang.C8cO5WsN.js` matches the verified build, the
packet-preview stylesheet rules are present, and Signing Requests defaults to **All statuses**.

The generic `.admin-dialog` width was overriding the packet-preview shell, leaving the review pane
at 34rem. The preview now uses a compound high-specificity selector with a 95vw × 94dvh desktop
workspace, a compact numbered navigation column, readable document rendering, zoom, previous/next,
full screen, per-document download and complete-packet print. Mobile is full-screen with a
collapsible document selector and no horizontal overflow. Signing request details failed because
the API returns the request row at the top level while the client expected a nested `request`
object; the client now accepts the real shape, enriches subject/commercial links, lists every
included agreement from the immutable snapshot, previews the exact historical packet, and
distinguishes permission, session, not-found, invalid-identifier and temporary errors. Verified:
unit **1,289** (1,288 pass, 1 pre-existing skip), browser **302/302**, `astro check` 0 errors, 45
pages, 2,717 links; screenshots inspected at 1920×1080, 1366×768, 768×1024 and 390×844. Production
read-only check found 14 signing requests (9 signed, 5 void) with valid snapshots. No live customer
email, signature, charge or destructive database operation. Evidence:
[`2026-12-02-PREVIEW-AND-SIGNING-REQUEST-RECOVERY.md`](2026-12-02-PREVIEW-AND-SIGNING-REQUEST-RECOVERY.md).

## Operational closeout, document reconciliation and commercial sales correction - 2026-12-02

Application code **`ac5ae65`** is live on `main` and `production-safe` in Cloudflare Pages
production deployment **`3773842d-1114-4d14-8a9c-62c0fff03f90`** (source `ac5ae65`). CI
`46938516257` (`production-safe`) and `46940942812` (`main`) are green; the main browser suite is
**298/298**. Live verification confirms the new commercial proposal CTA, no booking picker/Pay Now,
`facilityEnabled:false`, and an HTTP 409 `commercial_checkout_disabled` response. The owner withdrew public
commercial checkout: `facilityOnlinePaymentEnabled` is `false`, the server rejects facility
checkout attempts, and the public commercial/church estimator now shows a preliminary per-service
planning range + monthly planning range and submits **Request My Personalized Proposal** only. No
public facility submission holds an appointment, executes an agreement or creates a Stripe session.
Migration **77** archived five empty legacy packet starters, activated the completed
`customer.str`, `employee.onboarding` and `customer.specialty_addons` packets, and left 10 active
service packets with 0 empty active packets. Packet Preview now opens a real branded document
dialog from the Packets workspace; the Legal Approval Register panel and stray sidebar text were
removed; Demonstration Mode moved to Settings & Audit; commercial quick packets and private-asset
enforcement were added. Production D1 is at **77 migrations / 139 tables / 0 foreign-key
violations**; the pre-migration export SHA-256 is
`76CAB902E565AA8C3705BBD2DF92BA9BC1D63A94843FDA2FECAEB961A990BB71`. Verified: unit **1,288**
(1,287 pass, 1 pre-existing skip), `astro check` 0 errors, 45 pages, 2,717 links, targeted browser
regressions for packet preview, estimate engines, documents, commercial and demonstration mode.
No live customer email, charge, signature or real commercial transaction was created. Evidence:
[`2026-12-02-OPERATIONAL-CLOSEOUT.md`](2026-12-02-OPERATIONAL-CLOSEOUT.md).

## Commercial sales lifecycle and packet delivery - 2026-12-02

Application code **`e6eb93c`** is live on `production-safe` and deployed with Wrangler to Cloudflare
Pages branch `main` at `https://e788dd39.sparkling-standard-cleaning.pages.dev` (live at
`https://sparkling-standard.com`). Migration **76** activated the owner-approved
`customer.commercial`, `customer.church` and `customer.property_management` packets, deactivated
the empty legacy `packet.commercial_client` shell, made key custody conditional on retained access,
and removed the inactive saved-payment authorization from the property-management packet. Commercial
proposals now store legal business name, signer name/title, billing contact, responsible payer,
facility contact, payment arrangement and access custody; standard terms are auto-populated from
the approved library; the signing packet copies the active packet and adds a versioned facility
schedule. Admin Commercial Accounts now has a private PDF asset library and preview/confirm/send
packet delivery with history; 14 completed sales PDFs are in private R2. Tier A facility checkout,
public facility authorization fields, Net 15 owner approval and first-invoice payment links are
implemented, but public commercial checkout remains deliberately gated behind
`COMMERCIAL_CHECKOUT_ACTIVATED=true` until Stripe test-mode acceptance. Verified: unit **1,285**
(1,284 pass, 1 pre-existing skip), targeted commercial **94/94**, targeted browser **11/11**,
`astro check` 0 errors, 45 pages, 2,717 links, production D1 **76 migrations / 0 foreign-key
violations**, 14 private assets, unauthenticated packet APIs **401**. No live charge, customer
email, packet send, signature, calendar write or synthetic production customer was created.
Evidence: [`2026-12-02-COMMERCIAL-SALES-LIFECYCLE.md`](2026-12-02-COMMERCIAL-SALES-LIFECYCLE.md).


## Adversarial reliability and recruitment acknowledgment - 2026-12-01

Application code **`a4f15a4`** is live in Cloudflare Pages production deployment
**`1e1fbf13-3c38-43f0-a8cf-e618a65bded9`**. Website employment applications and resume
applications now send the exact owner-approved branded acknowledgment after durable storage, with
personalization fallback, delivery events, failure isolation, parallel recipient delivery and an
owner retry action. Direct email sent to `hiring@sparkling-standard.com` is not automated because no
inbound mailbox integration exists. Main CI `46545045910` green: unit **1,242** (1,241 pass, 1
pre-existing skip), browser **295/295**. Chromium, Edge, Firefox and WebKit live sessions each
selected Dec 2 at 7:00 AM; 25 read-only concurrent month requests all returned 200. Full findings
and unverified scenarios: [`2026-12-01-ADVERSARIAL-RELIABILITY.md`](2026-12-01-ADVERSARIAL-RELIABILITY.md).

## Monthly booking availability incident correction - 2026-11-30

Application code **`39d064a`** is live on `main` and `production-safe` (identical) in Cloudflare
Pages production deployment **`437463ad-5aef-443f-b40e-578f95263d4b`**. The owner's Firefox/Edge
December failure was a server/edge failure on `/api/availability-month`, not a hold or browser
defect. Fixed with range roster/time-off/hold loading, cached time formatters, a 15-second
single-flight month cache, one automatic transient-failure retry with inputs preserved, and a
31-day monthly health probe. Final CI `46536221962` / `46536228338` green; unit **1,238** (1,237
pass, 1 pre-existing skip), browser **295/295**. Live Chromium and Firefox sequential/concurrent
sessions each showed 30 enabled December days and selected Dec 2 at 7:00 AM; month/day
availability agreed. The GitHub deploy stage hit a Pages platform error and the verified build was
uploaded with Wrangler; the `production-safe` preview upload also hit a Cloudflare internal error
and remains a platform follow-up. No migration, customer booking, charge, refund, email or
calendar write. Evidence:
[`2026-11-30-MONTH-AVAILABILITY-INCIDENT.md`](2026-11-30-MONTH-AVAILABILITY-INCIDENT.md).

## Booking reliability hardening and final audit - 2026-11-30

Application code **`6831c39`** is live on `main` and `production-safe` (identical) in Cloudflare
Pages production deployment **`848a6062-b204-4f8a-8139-d029dae51b50`** (branch `main`;
`production-safe` preview `847fac9b-6eef-42ae-b861-84923d835397`). It adds customer-originated
recurring-plan propagation of the public two-crew planning policy with staffing-pending future
occurrences, a token-protected two-hour booking-health workflow with capacity-vs-failure
classification, endpoint authentication/timeout/unexpected-response failure recording, and one
controlled test-notification action. Verified: unit **1,236** (1,235 pass, 1 pre-existing skip),
browser **294/294**, `astro check` 0 errors, 41 pages, 2,713 links; CI `46353533641` and
`46353543485` green. Live authenticated probe `healthy` (31 slots on the readiness probe; workflow
probe 41 total/16 public); the single authorized test notification was provider-accepted for admin
and owner (2 sent, 0 failed, 0 suppressed) and owner inbox acknowledgement remains pending.
Production has 2 recurring plans, 0 customer-originated plans, 0 staffing-pending appointments and
0 active booking-availability alerts; no customer booking, charge, refund, email or calendar write
was created. No migration. Evidence:
[`2026-11-30-BOOKING-RELIABILITY-HARDENING.md`](2026-11-30-BOOKING-RELIABILITY-HARDENING.md) and
[`../audit/2026-11-30-FINAL-PRODUCT-AUDIT.md`](../audit/2026-11-30-FINAL-PRODUCT-AUDIT.md).

## Residential booking availability P0 - 2026-11-29/30

Application code **`c874fde`** (test-only follow-ups `81dced2`, `b8f194e`) is live on `main` and
`production-safe`. Public capacity had depended solely on the active/bookable roster anchor;
production had one real anchor. Added the owner-authorized two planning crews (non-personnel,
never stacked on two real anchors), staffing-pending planning holds/commitments, recoverable
availability responses with preserved inputs and a preferred-time request path, operational
alert/email monitoring with dedupe and recovery, and a real availability readiness probe. Live
verified: `realAnchorCrews:1`, `planningCrews:2`, 31 available December days, two-crew planning
probe 31 slots, and a live browser selection of Dec 1 at 7:00 AM without submitting a booking. CI
`46331373439` and `46331370239` green. No migration; no checkout/payment/pricing/gift/agreement/
schema change. Evidence:
[`2026-11-29-BOOKING-AVAILABILITY-INCIDENT.md`](2026-11-29-BOOKING-AVAILABILITY-INCIDENT.md).

## Careers branch presentation and payment-cost review - 2026-11-27

Application code **`4206a28`** is live on `main` and `production-safe` (identical). Public
`/careers/` presents Pensacola only while Tampa is `setup`; the same static page switches to the
shared Pensacola/Tampa Bay presentation from the authoritative `branches` row when Tampa is
activated, without a rebuild, and reverts on deactivation. Tampa applications are rejected with
`branch_unavailable` until the branch is `live` + `active`; historical applications and admin
records are unchanged. Payment processing cost recovery is not active; the investigation and the
owner-approval advertised-price alternative are in
[`docs/operations/PAYMENT-COST-RECOVERY.md`](../operations/PAYMENT-COST-RECOVERY.md). Verified:
unit **1,218** (1,217 pass, 1 pre-existing skip), browser **293/293**, `astro check` 0 errors, 41
pages, 2,676 links, smoke 21 pages; CI `46042742975` and `46042730795` green. Live `/careers/`
returns Pensacola-only content with no visible Tampa elements, live options report
`branches.tampa:false`, and the live form asset contains the new branch guard. No migration; no
live charge, booking, customer email or career application. Evidence:
[`2026-11-27-CAREERS-BRANCH-PRESENTATION.md`](2026-11-27-CAREERS-BRANCH-PRESENTATION.md). The
authorized SEO release that followed is recorded in
[`docs/seo/SEARCH-VISIBILITY-AUDIT-2026-11-27.md`](../seo/SEARCH-VISIBILITY-AUDIT-2026-11-27.md);
the read-only tracking audit is in
[`docs/analytics/TRACKING-AUDIT-2026-11-27.md`](../analytics/TRACKING-AUDIT-2026-11-27.md).

## Platform completion, change orders and backup correction - 2026-11-24/25

Application code **`aaa4c83`** is live on `production-safe` in Cloudflare Pages deployment **`9cea2813-c777-4dd6-97ab-f8e62c2ea845`**, verified on 2026-11-25 with served admin asset `/_astro/index.astro_astro_type_script_index_0_lang.DLPf6bre.js`. Migrations `0059` and `0060` add one-primary-invoice enforcement and signed change orders. The Customer File gains jobs, payments, communications and one chronological activity timeline; the Job File adds crew, finance, photos, communications, change orders and timeline. Signed change orders use the approved Additional Service and Add-On Authorization template, require owner approval, preserve the original agreement/invoice, and create one explicit supplemental invoice. Signing requests can be revoked, default to active, and no longer crash when a packet is missing or renamed. The master workspace was reconciled: the stale unspaced Downloads workspace is a dated legacy archive, two duplicate scheduled tasks are disabled, the start page/README are corrected, and a retained-path duplicate manifest exists; no files were deleted. Backup status was corrected: the local Windows daily and weekly encrypted backups are verified (latest weekly: 2,595 files, D1 60 migrations/104 tables, independent OneDrive download hash matched, isolated restore passed, `backup_runs` heartbeat recorded and stale incident resolved); the GitHub workflow is visible on `main` but remains blocked by zero repository secrets. Verified: unit **1,118** (1,117 pass, 1 pre-existing skip), browser **279/279**, `astro check` 0 errors, 41 pages, 2,631 links, smoke 21 pages, CI `45518441282` green; 60 production migrations and 0 foreign-key violations. No customer email, charge, review invitation, production record or branch was mutated. Evidence: [`2026-11-24-PLATFORM-COMPLETION.md`](2026-11-24-PLATFORM-COMPLETION.md) and `docs/audit/2026-11-24/`.

## Platform consolidation, document library and review suppression - 2026-11-24

Application code **`2a95955`** is live on `production-safe` in Cloudflare Pages deployment **`103a481a-b6aa-4162-b2f1-e1654c964c55`**, verified on 2026-11-24 with served admin asset `/_astro/index.astro_astro_type_script_index_0_lang.alIZjPxx.js`. Migration `0058` adds `document_family_state` and `customer_review_state`. The normal Document Library now shows one current approved version per family (27 families; 27 approved, 3 draft and 28 retired versions are separated into drafts/history), supports guarded draft deletion and family archive/restore, and publishes revisions transactionally when D1 batch is available. Review eligibility is now customer-level: reviewed, do-not-ask, opted-out, unknown and recently invited customers are not solicited again, invoice/PDF invitations are suppressed accordingly, and failed deliveries can be retried. The Customer File gains a review relationship card and quick actions for booking, completed service, estimate, invoice, agreement and contact. Production integrity: 0 foreign-key violations, 0 orphans, 0 duplicate invoice numbers, 0 duplicate per-appointment invoices; counts unchanged (12 customers, 14 properties, 21 appointments, 3 invoices, 6 signing requests, 1 review request, 58 templates). Verified: unit **1,114** (1,113 pass, 1 pre-existing 
skip), browser **278/278**, `astro check` 0 errors, 41 pages, 2,631 links, smoke 21 pages, CI `45504337889` green. The Leads workspace now defaults to active records and excludes archived, lost and converted inquiries unless explicitly selected. The audit also found the scheduled backup workflow is absent from the default branch and therefore not running; branch cutover and master-workspace cleanup require owner approval. No customer email, charge, review invitation, production record mutation or branch change was performed. Evidence: [`2026-11-24-PLATFORM-CONSOLIDATION.md`](2026-11-24-PLATFORM-CONSOLIDATION.md) and `docs/audit/2026-11-24/`.

## Data recovery, review design and backup closeout - 2026-11-20

The pre-existing residential and commercial prospect systems were recovered intact: 4,241 addresses (3,892 owner-occupied), 66 routes, 20 neighborhoods, 800 commercial prospects (16 sectors, 56 route groups, 192 Priority A). Protected copies, checksum manifests and a 1,932-file master index are in the master workspace. The review carousel now uses seven owner-approved reviews with consistent card heights and an accessible full-text dialog when needed; Laura's blank-line spacing is collapsed and Dennis/Laura photos are retained. New encrypted backups cover D1, application R2 (88 objects) and the master workspace; R2 parts were downloaded/rejoined/verified and an independent OneDrive copy was checksum-verified. Application code `e011105` is live in Cloudflare Pages deployment `df9fa304-c87c-4812-a5ad-47018356f999`. Unit suite 907 (906 pass, one pre-existing skip); 228 browser tests pass. Tampa full booking activation remains blocked by the missing branch-aware estimator/travel/scheduling path. Full detail: [`2026-11-20-DATA-RECOVERY-BACKUP.md`](2026-11-20-DATA-RECOVERY-BACKUP.md).

## Reviews, photographs, footer and Tampa inquiry corrections - 2026-11-20

The owner-approved carousel now displays seven reviews: Christina, Richard, Laura, Dennis D, K V, S Ismail and Rob & Christi Moore. Bob, Amanda and Elizabeth are excluded. The exact owner-supplied K V and S Ismail text is included, with K V's "bi-monthly" wording preserved. Dennis's two couch photographs and Laura's shower photograph were restored from the public Google review. The former rating/count summary and footer service-area paragraph were removed. Follow Us remains twelve transparent 44px official marks with no white circles. Tampa Bay now has a premium public page with a dedicated branch-assigned inquiry form; it creates a Tampa lead but no booking, quote or payment, and the page remains noindex until launch gates pass. Unit suite 907 (906 pass, one pre-existing skip); 228 browser tests pass. Application code `1d7c997` is live in Cloudflare Pages deployment `c6469de6-bf79-407c-a2a4-3f54c4051d35`. Screenshots: `docs/verification/2026-11-20-reviews-footer/`. Full detail: [`2026-11-20-REVIEWS-FOOTER.md`](2026-11-20-REVIEWS-FOOTER.md).


## Two-branch topology and B2B launchpad - 2026-11-20

Migration `0040` adds branch lifecycle/configuration and per-branch immutable pricing versions. Production D1 was backed up and verified before application; Pensacola remains live and Tampa Bay remains setup/prelaunch. The owner gained a server-scoped All/Pensacola/Tampa view, Branches & Launch setup and branch-specific pricing control. Public `/locations/pensacola/` is indexable; `/locations/tampa-bay/` is noindex and excluded from the sitemap. The commercial/institutional campaign launchpad was generated in the Windows master workspace with six print-ready Pensacola one-pagers, scripts, checklists, pipeline and 30/60/90 plan. Full unit suite 907 (906 pass, one pre-existing skip); 228 browser tests pass. Migrations and deployment are live. Full detail: [`2026-11-20-TWO-BRANCH-B2B.md`](2026-11-20-TWO-BRANCH-B2B.md).

## Production activation and admin address autocomplete - 2026-11-19

Application code **`019fad6`** is live on `production-safe` (Cloudflare Pages production deployment `f890914f-32fc-4691-9557-009214a9e380`). Migrations `0038` and `0039` are applied to production D1 and verified; legacy customer/appointment/invoice/payment counts match the pre-migration backup. Google Places (New) admin address autocomplete is live and the production endpoint returned real predictions/details for a synthetic Pensacola address. Quick Estimate calculation and PDF generation were exercised against production without creating business records. Encrypted D1 and 2.5 GB master-workspace backups were created, uploaded to private R2, downloaded, rejoined and restore-verified. CI `validate` and `browser` passed; local suite 902 tests (901 pass, 1 pre-existing skip) and 225 browser tests passed. No live charge, refund, customer email, legal execution or production customer record change was performed. Full detail: [`2026-11-19-PRODUCTION-ACTIVATION.md`](2026-11-19-PRODUCTION-ACTIVATION.md).

## Master production closeout - 2026-11-19

Application code **`054d395`** remains in production history. It delivered the Quick Estimate, document packet builder, admin improvements and backup tooling. Evidence: [`2026-11-19-MASTER-CLOSEOUT.md`](2026-11-19-MASTER-CLOSEOUT.md).

## Invoice payment receipts - 2026-11-19

Application code **`85d5178`** is deployed in Cloudflare Pages production deployment `c70d8b1d-2a1a-4b59-b9e6-b44f663d8351`. Migration `0037` adds idempotent invoice receipt delivery. The invoice-payment webhook now sends one branded itemized receipt after verified payment, records Resend status and exposes an owner resend action. No live receipt was sent during verification. Full detail: [`docs/verification/2026-11-19-INVOICE-RECEIPTS.md`](2026-11-19-INVOICE-RECEIPTS.md).

## Invoice payment link - 2026-11-19

Application code **`e324f0b`** is deployed in Cloudflare Pages production deployment `1c8ef822-9864-4cb7-b4ff-25711d3983bc`. The production billing gate is enabled. Admin can preview an invoice email and create/reuse the exact-balance Stripe Checkout Session, then email the PDF plus secure link; failed link creation sends no email. No live link, charge or refund was created. Invoice branding uses Sparkling Standard Cleaning Co. and Standards That Sparkle. Full detail: [`docs/verification/2026-11-19-INVOICE-PAYMENT-LINK.md`](2026-11-19-INVOICE-PAYMENT-LINK.md).

## Admin promotion selection - 2026-11-19

Application code **`4f70ea3`** is deployed in Cloudflare Pages production deployment `485aa2f2-9218-4e8e-b3f0-d5ec07b26018`. New Booking loads active database promotions and applies the chosen code through the shared server eligibility rules; the account-level FRIENDS15 benefit remains automatic unless a one-time promotion is selected. No live customer quote or charge was created. Full detail: [`docs/verification/2026-11-19-ADMIN-PROMOTION-SELECTION.md`](2026-11-19-ADMIN-PROMOTION-SELECTION.md).

## Invoice payment terms - 2026-11-19

Application code **`7e85818`** is deployed in Cloudflare Pages production deployment `db47fe16-c166-4001-b6d2-72bbe9ee12fc`. Residential invoices default to the issue date (due immediately); commercial/church invoices default to Net 15; explicit due dates override. The admin invoice form selects the service type. No existing invoice or payment was modified. Full detail: [`docs/verification/2026-11-19-INVOICE-TERMS.md`](2026-11-19-INVOICE-TERMS.md).

## FRIENDS15 persistent benefit - 2026-11-19

Application code **`45dd3a2`** is deployed in Cloudflare Pages production deployment `7317b104-14f4-4e49-9082-6f8e0bd1e94b`. Migration `0036` adds persistent customer promotional entitlements, owner-only preview/apply/remove, recurring-plan price application/restoration, manual-quote application, safe invoice adjustment and audit history. No customer benefit was assigned during release. Full detail: [`docs/verification/2026-11-19-FRIENDS15-PERSISTENT-BENEFIT.md`](2026-11-19-FRIENDS15-PERSISTENT-BENEFIT.md).

## Property routing repair - 2026-11-18

Application code **`01a5601`** is deployed in Cloudflare Pages production deployment
`90cf1513-9a7a-4165-bed2-41c7ba69f7c8`. A saved property with null coordinates was being converted
to `(0,0)` and routed as 7,151 miles one way. The manual booking path now geocodes null/zero saved
coordinates, rejects the sentinel at the route boundary, and uses only verified routes for mileage.
The affected active property was repaired through an audited reversible D1 update; its verified
route is 16.4 miles / 24 minutes. Full detail:
[`docs/verification/2026-11-18-PROPERTY-ROUTING-INCIDENT.md`](2026-11-18-PROPERTY-ROUTING-INCIDENT.md).

## Invoice PDF and email delivery - 2026-11-18

Application code **`e9ea0f0`** is deployed in Cloudflare Pages production deployment
`cc93b287-0c40-4239-b7ee-657627f5d812`. The admin invoice view downloads a generated PDF and can
email an open/partially paid/overdue invoice with that PDF attached through Resend. Internal notes
are excluded; payments, balance and secure Stripe payment links are included. Draft, void and paid
invoices cannot be emailed. No live customer invoice was sent. Full detail:
[`docs/verification/2026-11-18-INVOICE-DOCUMENTS.md`](2026-11-18-INVOICE-DOCUMENTS.md).

## Checkout discounts and promotion controls - 2026-11-18

Application code **`3efa854`** is deployed in Cloudflare Pages production deployment
`d44b1ff1-5908-4303-b228-e119af83ffa0`. Migration `0035` adds owner-controlled Community Support stacking.
Promo codes now have a visible Remove action, THANKS75 can coexist with Community Support when
explicitly enabled, and FRIENDS15 cannot stack with it. FRIENDS15 recurring-visit duration remains
pending owner terms. Full detail:
[`docs/verification/2026-11-18-CHECKOUT-DISCOUNTS.md`](2026-11-18-CHECKOUT-DISCOUNTS.md).

## Address-first scheduling and scroll correction - 2026-11-17

Application code **`40d5a56`** is deployed in Cloudflare Pages production
deployment `9ee042cb-5252-4d4a-b487-4fcc83237cdd`. The residential Step 1 now verifies the
service address before the appointment calendar is revealed; changing the
address re-locks scheduling and clears the invalidated appointment. Date and
time selection scroll to the times/picker, selected time plus Continue stay in
view, Continue lands on the next step heading, and Back returns to the Step 1
address question. The five-second final reveal is unchanged. Full evidence:
[`docs/verification/2026-11-17-ADDRESS-FIRST-SCHEDULING.md`](2026-11-17-ADDRESS-FIRST-SCHEDULING.md).

## Hayli age-reference removal - 2026-11-11

Application code **`509feb8`** is deployed in Cloudflare Pages production
deployment `ec38df2e-f69c-4ad6-a331-6a2ee44b7e3e`; `main` and `production-safe`
are synchronized. All public references to Hayli's age, date of birth, youth and
age-related marketing were removed from the About page, homepage founder band,
founder config, SEO/OG metadata and rendered output. The founder is presented only as
Hayli, founder and owner-operator, with her experience, quality-inspection
background and detail standards. Internal marketing guidance was scrubbed to
prevent re-publication. No customer review, photo, private record, pricing,
estimate, booking or payment logic was changed. Full audit:
[`docs/verification/2026-11-11-AGE-REFERENCE-REMOVAL.md`](2026-11-11-AGE-REFERENCE-REMOVAL.md).

## Estimator scrolling and checkout UX repair - 2026-11-11

Application code **`4106d59`** is deployed in Cloudflare Pages production
deployment `9ec1b492-0f02-401b-bc93-9af9e18d4151`; `main` and `production-safe` are
synchronized. Address confirmation now re-anchors to availability instead of
dropping below it; every step transition targets its heading with a settled
scroll pass; the five-second final reveal is framed once and never replays on
return. The final checkout has one combined Apply button, a server-selected
best non-stackable offer, itemized saving/gift lines, updated totals and a
scroll back to the breakdown. Gift value remains payment tender after
promotion and tax. Full evidence:
[`docs/verification/2026-11-11-ESTIMATOR-SCROLL-CHECKOUT.md`](2026-11-11-ESTIMATOR-SCROLL-CHECKOUT.md).

## Estimator refinements and gift promotions - 2026-11-11

Application code **`99db643`** is deployed in Cloudflare Pages production
deployment `bef7159b-f0bf-4daf-b651-13c4852e7008` (source `99db643`); the documentation
closeout is `9efccb2` in deployment `eb3a396e-6b54-43f5-8970-fde1cb9cabcc`. `main`
and `production-safe` are synchronized on the same commit. Migration `0034`
adds the promotion scope and is applied to production D1. The owner promotions
table now shows database, static, bundle and eligibility offers; cleaning
promotions cannot discount gift certificates, and gift-specific promotions
reduce only the purchase price while preserving face value. The estimator gained
the neutral promo placeholder, the **Your appointment for** / **Reschedule**
card, a permanent **Add-ons** breakdown row and consistent top-of-step scrolling.
THANKS75 remains active unchanged. Full evidence:
[`docs/verification/2026-11-11-ESTIMATOR-PROMOTIONS-REFINEMENTS.md`](2026-11-11-ESTIMATOR-PROMOTIONS-REFINEMENTS.md).

## Admin enhancements - 2026-11-10 (promotions and data controls)

Application code **`2265fa6`** is deployed in Cloudflare Pages deployment
`894430e4-a6c1-46dd-aeb6-1377ab8efe17` (source `2265fa6`); GitHub `validate` and
`browser` passed on both `main` and `production-safe`. Migrations `0032`-`0033`
are applied to production D1 (74 application tables). THANKS75 is active with
the owner-approved terms. The owner Promotions &
Discounts screen, public promo-code validation, checkout discount and redemption
lifecycle, and the Data & Storage tab were added. The Thanksgiving Deep Clean
Special is seeded as a **draft** only. Full details and remaining limitations:
[`docs/verification/2026-11-10-ADMIN-PROMOTIONS-DATA.md`](2026-11-10-ADMIN-PROMOTIONS-DATA.md).

## Final operational audit - 2026-11-10

Full system-by-system evidence and the complete categorized pending inventory:
[`docs/verification/2026-11-10-FINAL-AUDIT.md`](2026-11-10-FINAL-AUDIT.md).

**Verified after this audit:**

- **Google Calendar is working again.** `/api/booking-status` reports
  `connected:true`, `eventReadOk:true`, timezone `America/Chicago`; availability
  returns real slots. The earlier `auth_failed` coincided with the expired
  Google Workspace trial. The billing restoration is the confirmed cause of the
  recovery; the exact provider error is not independently recoverable from the
  repository. No credential rotation was performed.
- **Stripe Customer synchronization is now implemented.** Public checkout
  resolves the D1 customer by quote/hold reference (never email alone), reuses
  or creates exactly one Stripe Customer with deterministic idempotency, and the
  webhook projects the same Stripe customer into D1. Unit tests cover reuse,
  concurrent creation, legacy adoption, deletion recovery and guest handling.
- **Executed agreements now email the owner.** The immutable executed copy is
  generated first, queued in the durable outbox with a request+SHA idempotency
  key, and sent to `owner@sparkling-standard.com` with the executed-copy
  attachment. Provider failures remain queued for retry; duplicates are
  suppressed; pending verification/countersignature suppresses premature email.
- **Automatic photo retention is now running outside GitHub.** The daily
  `sparkling-standard-photo-cleanup` Worker is deployed against the private R2
  bucket. A production dry run scanned 22 `leads/` objects with 0 eligible;
  the real run deleted 0. It can only match server-generated photo/sidecar keys.
- The flaky estimate-UX browser wait was hardened after one GitHub-only failure.

**Final verification:** 839 unit tests (838 pass, 1 pre-existing skip),
208 browser tests (all pass), `check` 0 errors (1 pre-existing hint), build,
validation and smoke all passed. **Application code `a48d3e5` is deployed in
Cloudflare Pages deployment `65fb9eb3-efdf-48cb-9f60-6880cdcd19ef`**; GitHub
`validate` and `browser` passed on both `main` and `production-safe` (runs
`42914568644` and `42914568562`). The documentation closeout follows with no
application-code change.

## Production release - 2026-11-10 repository reconciliation

**Application code release:** `bc53f55ab966d9c7905b900cf3741717b978998f` (the documentation
closeout commit follows on the same branch). **`main` and `production-safe` are synchronized**,
and the local checkout is on `production-safe`. **Cloudflare Pages canonical deployment at code
release:** `7e7aa0d6-9756-4dca-b698-2f48a02baec5` (source `bc53f55`, production branch
`production-safe`, Active). The final closeout deployment contains no application-code change; the
exact final deployment ID is recorded in the reconciliation report.

**Branch reconciliation**

- `origin/main` was 30 commits behind `origin/production-safe`; the local checkout was still
  `main` at `99da1e2` (58 behind `origin/main`). No unpushed commit on any local branch contained
  unique completed work: every local-only branch was patch-equivalent to the remote history except
  the old `initiative-6.1-facility-pricing` branch, whose three commits were superseded by the
  production-safe facility-pricing implementation.
- Two live Cloudflare deployments (`15128fd`, `875492a`) were **not GitHub commits**. Their delta
  versus `production-safe` was recovered by comparing the deployed bundles: one unpushed admin
  enhancement (wrapped recurring-duration control plus calendar sync labels). It is now in source,
  and the rebuilt admin JS/CSS hashes exactly match the prior live deployment
  (`index...DXiy3Jqn.js`, `index.Bk1RNG0-.css`).
- `main` and `production-safe` now point at the same final commit; the local checkout is on
  `production-safe`.

**Scope**

- Runtime delivery readiness for Residential, STR, Commercial, Church and Contact forms:
  `GET /api/lead-readiness` (plus the `GET /api/lead` alias) reports `owner_email`, `database`,
  `customer_email`, `turnstile` and `photo_storage` booleans. A shared controller hides the warning
  unless the server explicitly reports no delivery path. The false "Request delivery is not
  connected on this preview build" message is gone.
- Recovered the unpushed live recurring-duration/calendar-sync admin delta without regressing any
  production-safe feature.
- No pricing, booking, customer, payment, credential or legal-agreement data was changed. No live
  card charge, refund or gift purchase was performed.

**Backup and restore**

- Encrypted D1 backup: `C:\Users\thoma\Documents\Sparkling-Standard-Master\backups\2026-11-10-reconciliation\d1-production-2026-11-10.sql.enc`
  (AES-256-GCM; key stored separately in the private master archive). Plaintext SHA-256:
  `985bd1e0624dafedb54850a33507793bce3cd4eedff4e3fbdcc95f97351740c2`.
- Restore verification: **PASS** - 72 tables, SQLite integrity `ok`, 0 foreign-key violations.
- R2 buckets verified: `sparkling-standard-documents` and `sparkling-standard-lead-photos`. No
  object-level R2 archive was possible from this environment because Cloudflare exposes no object
  listing API and no S3 credentials were available; R2 data is unchanged by this release.

**Final verification (on the reconciled code)**

| Check | Result |
| --- | --- |
| Unit suite | **824 tests: 823 passed, 1 pre-existing skip, 0 failed** |
| Browser suite | **208 passed, 0 failed** |
| Type check | `npm run check` 0 errors, 0 warnings, 1 pre-existing hint |
| Build + validation + smoke | `npm run build`, `npm run validate`, `npm run smoke` all passed |
| Migrations | 31 applied; no new migration required by this release |
| Production forms | All four estimate engines + Contact return 200; warning absent; delivery node present |
| Production readiness | `/api/lead`, `/api/lead-readiness`: `ready:true`, owner email, D1, customer email and photo storage true |
| Production admin/employee/documents | `/admin/`, `/employee/`, `/document-sign/` return 200 |
| Production D1 | 5 leads, all `delivery_status: sent`; no test data written |
| Production admin bundle | `admin-duration` and calendar sync labels present; matches the prior live bundle |

**Owner-only actions**

1. **Google Calendar is connected and working** after the Google Workspace payment. No
   reauthorization or credential rotation is required now; keep Workspace billing active and
   monitor it.
2. **`GOOGLE_CLIENT_SECRET` is stored as `plain_text` in Cloudflare.** It is visible to authorized
   project readers and appeared in the authorized deployment-audit API response used during the
   reconciliation. It is not present in the repository, public HTML/client bundles or any public
   endpoint. Rotation is optional unless account access is shared or audit logs are retained
   beyond the authorized owner; if rotated, Calendar must be reauthorized.
3. No live Stripe card charge or paid-webhook transaction has been performed; a controlled live
   test remains the owner's decision.

## Production release - 2026-11-07

**Production code:** `a4f0b85` on `production-safe`. **Cloudflare Pages
deployment:** `4c008a4c-8847-4744-be94-4841a2b06bee` (Active).
**Migrations:** 31 total; `0029`, `0030`, `0031` applied successfully in order.
**Backup:** `sparkling-standard-20261107-123919.ssbk`, SHA-256
`fa664faa93c584008b1274d9a8848681a926711ea504f481fada2687492231c6`; restore test
passed.

**Deployed scope:** the complete remediation commit `5f8e264` (admin manual
booking, booking recovery, recurring administration, financial, document, CRM,
security, infrastructure, accessibility and SEO work), the estimator UX
corrections `d96cd2e`, and the CSP/Maps fixes.

**Production verification:** homepage, service pages, four estimator routes,
admin page, document/gift/invoice/authorization token pages and employee portal
returned 200. Live Google availability produced real slots; the calendar picker,
address confirmation, final-step scroll and 320–1280px CTA layout passed a real
browser flow with no console/page errors. Checkout readiness is live mode with all
checks true. Webhook rejects unsigned requests (400). Every admin/employee API
rejects unauthenticated requests (401). Production pricing fingerprint matches the
local source exactly. D1 foreign-key check is clean and business counts match the
pre-deployment backup (6 customers, 6 requests, 1 appointment, 0 payments).

**Regression found and fixed during smoke:** the initial CSP tightening blocked
Google Maps scripts and fonts. Production smoke caught it; `9eee9cd` and `a4f0b85`
added only `maps.googleapis.com`, `maps.gstatic.com`, `fonts.googleapis.com` and
`fonts.gstatic.com`, and the final browser check shows zero CSP errors. A
`security-headers` test now guards the explicit allowlist.

**Not performed:** real-money charges/refunds, live Stripe session races, real
customer emails, appointment changes, legal-document activation, owner MFA
enrollment, Google secret rotation or off-site restore.

## Local estimator UX release candidate - 2026-11-07 (not deployed)

**Branch:** `remediation/audit-2026-11-01`. This candidate includes the earlier
remediation commit `5f8e264` plus the estimator UX corrections below. Production
remains `e81e225` on `origin/production-safe` until owner approval.

**Corrections:** the calendar no longer auto-scrolls to the appointment-window
container; selecting Morning or Afternoon targets the exact-time picker heading
and keeps the hour/minute controls in view. Address confirmation and late geocoding
no longer cause surprise scrolling. Entering the final step performs one controlled
scroll to the start of the estimate content; totals, extras and terms changes do not
scroll again. The mobile-only shortened CTA labels were removed, so mobile and
desktop wording are identical. Calendar and month availability show concise
"Checking…" spinner states with empty/error states, a working retry, and request
cancellation so stale responses cannot replace newer results.

**Verification:** typecheck 0 errors; unit suite **813 tests: 812 passed, 1 skipped,
0 failed**; browser suite **200 passed, 0 failed**; build and `validate-site`
passed; rendered SEO lengths remain within limits. New Playwright coverage proves
both appointment windows stay in view, address confirmation keeps the viewport,
Step 5 scrolls to its heading, terms changes do not scroll, CTA wording matches at
320/360/375/390/430/768/1280px with no overflow, loading appears/clears, retry works
and rapid date changes cannot display stale availability.

**Release prerequisites:** fresh encrypted backup
`sparkling-standard-20261107-123919.ssbk` (SHA-256
`fa664faa93c584008b1274d9a8848681a926711ea504f481fada2687492231c6`, D1+R2,
66 R2 objects) and local restore test passed. Apply migrations `0029`–`0031` before
deploying code. No pricing values, financial records, legal documents or Cloudflare
bindings were changed by this UX pass.

## Local remediation checkpoint - 2026-11-03 (not deployed)

**Branch:** `remediation/audit-2026-11-01` (local only). **Production remains**
`e81e225` on `production-safe` / deployment `f66c6d39-056f-4168-a8f8-f8fdcda68b91`
until the owner authorizes deployment.

**Scope:** completed BOOK-09 (admin manual estimate and one-time booking creator),
BOOK-07 (shared calendar-first commitment with durable recovery records, atomic D1
appointment writes, reschedule rollback, and duplicate Stripe-settlement claims),
BOOK-04/10 recurring occurrence administration and full-roster Worker pagination,
FIN-04 gift-covered cleaning payment projection, FIN-06 server-derived tax
jurisdiction, DOC-03/04 branch-owned signing requests with bound signer identity,
countersignatures and immutable executed copies, CRM-01/02/05/06 branch/assignment
and time-correction fixes, CRM-03 payload/signature/gift anonymization, SEC-03
token-page analytics isolation, SEC-06 canonical gift administration identity,
photo legacy-token removal, durable public D1 rate limits, CSP tightening, INF-02
CI/production-branch validation, INF-04 actionable monitoring, UX-01/02/03 fixes,
SEO-01 measured metadata lengths, and MAINT-03 customer-credit application.

**Verification:** typecheck **0 errors**; unit suite **813 tests: 812 passed, 1
skipped, 0 failed**; browser suite **194 passed, 0 failed**; build and
`validate-site` passed; every page title is now ≤60 characters and every
description ≤160 characters after rendering. New migrations `0029`–`0031` are
additive; existing tests apply them through the same migration harness.

**Not verified / deliberately deferred:** no production deployment, D1 migration
application, real-money Stripe charge, live Stripe session race, off-site backup
restore, owner MFA enrollment, Google OAuth secret rotation, or Cloudflare preview
resource isolation was performed in this pass. Those remain owner-authorized
production actions. The legacy `/gift-admin/` page is retired when the canonical
database is bound; `/admin/` is the only identity path.

## Verified - 2026-11-02 paid-booking signature recovery

**Release:** `e81e225` on `production-safe`; Cloudflare Pages deployment
`f66c6d39-056f-4168-a8f8-f8fdcda68b91`.

**Scope:** a paid booking whose required approved documents are still outstanding no
longer confirms silently. Auto-confirm creates or rotates a secure signing request,
returns the signing link to the webhook, emails the customer when an address is
available, and leaves the booking in pending-owner-review with an explicit
`documents_required` reason. The owner notification includes the private signing
link. This closes the post-payment document dead end without inventing agreement
wording or activating unapproved templates.

**Verification:** unit suite **796 tests: 795 passed, 1 skipped, 0 failed**; the
documents integration test proves an unsigned paid commitment creates exactly one
signing request and returns a token/email; typecheck, build and validation passed.
**Not verified:** no owner-approved legal template or live Stripe payment was used;
post-payment email delivery was not exercised against Resend production.

## Verified - 2026-11-02 invoice checkout link integrity

**Release:** `385fcf5` on `production-safe`; Cloudflare Pages deployment
`5ddc560d-4a0a-4fdf-a382-fbef88b509dc`.

**Scope:** an existing invoice payment link is reused only when Stripe confirms the
stored session is open and its amount still equals the invoice balance. A stale,
mismatched or unverifiable session is expired and cleared before a new link is
created; a completed session is rejected for reconciliation instead of creating a
second charge. No customer price or historical invoice was changed.

**Verification:** unit suite **795 tests: 794 passed, 1 skipped, 0 failed**; the
admin/invoice suite includes the stale-session expiry test; `npm run check`, build
and validation passed; production homepage, `/admin/` and live checkout readiness
returned 200. No live Stripe session was expired or paid during verification.

## Verified - 2026-11-02 complete customer property profiles

**Release:** `2f1ddad` on `production-safe`; Cloudflare Pages deployment
`012ddfd6-9e67-4481-9910-55977d402853`. Migration `0028_property_profiles.sql`
applied to production D1 (28 migrations total).

**Scope:** complete per-property profiles in the existing Admin → Customers flow:
label, full address, property type, square footage, bedrooms, full/half bathrooms,
floors/stories, STR beds, pets, access and parking instructions, and internal
property notes. The first property can be entered with a new customer; existing
customers can add and independently edit multiple properties. Property update
never rewrites historical quotes, bookings, invoices or payments.

**Data preservation:** before/after production counts were customers **5**,
properties **3**, booking requests **6**, payments **0**; all pre-existing rows
remain. A verified encrypted backup was created first:
`sparkling-standard-20261102-181719.ssbk` (SHA-256
`394c2f4ece3229a4079885dc973ab82f86c57965c802b143c3642f2f3ed17091`).

**Verification:**

| Check | Result |
| --- | --- |
| Unit suite | **794 tests: 793 passed, 1 skipped, 0 failed** |
| Browser suite | **192 passed, 0 failed** (includes customer property profile tests at desktop and phone width) |
| Type check | 0 errors, 0 warnings, 1 hint |
| Build + validation | `npm run build` and `npm run validate` passed |
| Production admin bundle | contains the new property-type, square-footage and internal-note controls |
| Production `/admin/` | 200 |
| Production `/api/admin/customers` unauthenticated | 401 |
| Production homepage | 200 |
| D1 | 28 migrations; nine new property columns present; existing properties preserved |

**Not yet verified:** the owner has not yet exercised the production form with her
real account; no real customer record was edited during verification.

## Verified - 2026-11-02 checkout session supersession release

**Release:** `14a1f5d` on `production-safe`; Cloudflare Pages deployment
`87309f44-67e6-4352-b8be-706929fa628d`. Migration `0027_checkout_session_registry.sql`
applied to production D1 (27 migrations total; table empty at release).

**Scope:** one active Stripe Checkout Session per booking hold. A new attempt must
expire and supersede the previous session before claiming the D1 slot; a completed
slot blocks a second charge; expired webhooks release the slot. The partial unique
index is the database-level backstop. No customer price, quote, payment or booking
record was changed.

**Verification:**

| Check | Result |
| --- | --- |
| Unit suite | **794 tests: 793 passed, 1 skipped, 0 failed** |
| Browser suite | **190 passed, 0 failed** |
| Type check | 0 errors, 0 warnings, 1 hint |
| Checkout registry tests | 4/4 pass (single active slot, supersede, completed/stale handling, schema unique index) |
| Checkout integration | A second attempt for the same hold expires/supersedes the first and the registry keeps exactly one open slot |
| Production `/api/estimate-checkout` | 200, live mode, all readiness checks true |
| Production homepage | 200 |
| D1 | 27 migrations; `checkout_sessions` exists and is empty |

**Not yet verified:** no live Stripe test-mode checkout or refund was performed; no real
customer session was superseded in production.

## Verified - 2026-11-02 pricing accordion correction

**Release:** `970a95f` on `production-safe`; Cloudflare Pages deployment
`8cfcf293-1da3-4cb3-83db-b05e76372167`. Every Pricing & Estimator Control accordion
starts collapsed, toggles independently, and preserves the open sections across a
draft save. The browser regression test covers the default state, independent open/close,
and post-save state. No pricing value or calculation changed.

## Verified - 2026-11-02 owner pricing control release

**Release:** `25e245b` on `production-safe`; Cloudflare Pages deployment
`f376c632-e712-4ffe-aae2-921b8a53b6fd` (source `25e245b`). Previous production was
`7c439d6` / deployment `3ccfffb1-922a-4398-a383-01f8191ef666`.

**Scope:** owner Pricing & Estimator Control Center: allow-listed pricing catalog, versioned D1
draft/publish/rollback store, four-engine side-effect-free simulator, admin tab, public active
pricing endpoint, and request-scoped server verification configuration. Migration
`0026_pricing_control.sql` was applied to production D1 with 25 existing migrations preserved
(26 total). No customer price, rate, discount, travel assumption or engine calibration was changed;
the source baseline remains active until the owner publishes a version, and the live
`/api/pricing` response reported `source: true` with the existing source fingerprint.

**Verification (exact code `25e245b`):**

| Check | Result |
| --- | --- |
| Unit suite | **789 tests: 788 passed, 1 skipped, 0 failed** |
| Browser suite | **190 passed, 0 failed** (includes the new owner pricing-control browser test) |
| Type check | `npm run check` 0 errors, 0 warnings, 1 hint |
| Build + validation | `npm run build` and `npm run validate` passed |
| Golden master | Residential, recurring first/ongoing, deep, STR, travel, office and church prices match the pre-control values |
| D1 | Migration `0026` applied and tracked; `pricing_versions` exists; 0 versions published |
| `/api/pricing` | HTTP 200, `source: true`, `version: null`, existing source fingerprint, minimum job unchanged |
| `/admin/` | HTTP 200; Pricing & Estimator Control navigation present |
| `/api/estimate-checkout` | HTTP 200, live mode, all readiness checks true |
| Homepage | HTTP 200 |

**Not yet verified:**

- The owner has not yet exercised the production admin tab with her real account; the tab was
  verified in the browser suite against a mocked authenticated API and the endpoint enforces an
  authenticated owner session plus CSRF.
- No production draft, publish or rollback was performed; the table starts empty by design.
- No real-money payment or refund was involved in this release.

## Verified - 2026-11-01 booking, recurring, document and employee release

**Release:** `7eab309` on `production-safe`; Cloudflare Pages deployment
`71be4e9f-f1aa-432c-9681-fd5f8cb4e077` (source `7eab309`) is active. The previous production
checkpoint was `aeeaa922-a931-45e2-8b1f-eb2f4d05ba94` (source `0983ca0`).

**Scope:** dynamic booking resources and qualifications, recurring scheduling with the daily
replenishment Worker, document management and e-signature, employee invitation/auto-link and the
document gates before payment/confirmation. Migrations `0017`-`0020` were applied after a verified
production D1 export. The private documents R2 bucket is bound to both environments.

**Credential recovery (values never recorded here):**

- Google OAuth was reauthorized through the existing Desktop client; Calendar read and a synthetic
  create/delete write cycle passed against `Sparkling Standard - Bookings`.
- The private dispatch origin was verified against the live production route (0.0-mile self-route).
- The rotated Stripe key authenticated and the existing live webhook endpoint was enabled.
- The live webhook signing secret verified a byte-exact synthetic `ping` event with HTTP 200
  `ignored`; no payment or booking record was created.
- Resend authenticated and the `sparkling-standard.com` sending domain is verified.
- The private documents R2 bucket passed a synthetic put/get/delete round trip.
- Cloudflare production and preview secret inventories were restored with targeted updates; the
  old deployment was never overwritten.

**Local verification (exact final code):**

| Check | Result |
| --- | --- |
| Unit suite | **759 tests: 758 passed, 1 pre-existing skip, 0 failed** |
| Browser suite | **189 passed, 0 failed** on the final run (one map-animation flake passed in isolation and on rerun) |
| Type check | `npm run check` 0 errors, 0 warnings, 1 hint |
| Build + validation | `npm run verify` passed (links, SEO, marketing/QR, GTM artifacts, checklist leaks) |
| Pricing configuration | `config:validate` passed; automatic version unchanged |
| D1 | **20 migrations applied, 65 tables**, 0 document templates/bundles/signatures, 0 recurring plans, 0 payment events, 0 gift certificates; Hayli is the only team member |

**Production verification:**

| Check | Result |
| --- | --- |
| `/api/booking-status` | Calendar connected, `America/Chicago`, `auto_confirm`, `eventReadOk:true` |
| `/api/availability` | `enabled:true`, 37 slots for 2026-11-03 |
| `/api/travel` | self-route 0.0 mi and Pensacola 15.1 mi, Google route verified |
| `/api/estimate-checkout` | `enabled:true`, live mode, all readiness checks true |
| `/api/photo-upload` | `enabled:true` |
| Core pages | `/`, `/estimate/`, `/estimate/residential/`, `/admin/`, `/employee/`, `/document-sign/`, robots and sitemap return 200 |
| Webhook | byte-exact synthetic `ping` returned 200 `ignored` |
| R2 | documents bucket synthetic round trip passed |
| Live booking lifecycle | availability, hold, confirmation, event read, conflict block, idempotent re-confirm, cancellation and availability restoration passed |
| Reschedule | event moved to the requested instant and retained the same event ID; the owner script now compares instants rather than offset-formatted strings |
| Recurring Worker | deployed with `0 9 * * *`; public workers.dev route disabled (404); token accepted by the Pages endpoint with a zero-plan run |

**Not verified / blocked:**

- No real-money Stripe charge, refund or gift purchase was performed.
- Document templates, bundles and signatures are empty pending owner upload and approval; no draft
  legal agreement was activated.
- Employee portal activation still requires a supervised first clock-in/out and timecard approval.
- The live booking test did not create a D1 appointment or send a customer email.

## Owner-verified - 2026-10-31 Google Calendar writes

The owner confirmed that production Google Calendar appointment creation and
cancellation/deletion work correctly through the admin panel. These calendar
write paths are **OWNER-VERIFIED**; no additional synthetic production
appointments were created for retesting.

## Verified - 2026-10-31 owner approval, address payment and estimator UX fixes

**Release:** `69d5702` on `main`; Cloudflare Pages deployment
`00f1be41-0664-4b0c-a414-be01e2b71954`; GitHub run `41159074048` (validate and browser passed).

- **SPARKLE15:** 15% off the eligible first recurring visit, capped at $100; excludes travel, tax
  and extras; no stacking; minimum-job protection. Legacy SPARKLE100 claims keep their original
  $100 fixed terms. Client, server verification, checkout and receipt use the same engine.
- **Confirmed property pin:** a numbered manual address whose exact geocode fails may be positioned
  and confirmed by the customer. The server independently checks the complete fields, coverage,
  coordinates, live route and recomputed total; the quote stays preliminary and never claims a
  geocoded exact match. Pay Now is available; a genuine failure shows **Verify Address to Pay
  Online**.
- **Photos:** Step 3 is optional. The compact modal offers Add Photos Now or I'll Add Them Later;
  deferral is remembered and Pay Now records a pending-photo status.
- **Mobile:** final step has no Back; Pay Now stacks above full-width Pay Later at 320?430px.
- **Content:** recurring selection scrolls to the top of the Deep Cleaning notice; the large green
  preliminary box is now a concise muted disclosure; the add-on accordion sits below Your Cleaning
  Details.

| Check | Result |
| --- | --- |
| Unit suite | **714 tests: 713 passed, 1 pre-existing skip, 0 failed** |
| Browser suite | **189 passed, 0 failed** |
| Type check | `npm run check` 0 errors/warnings/hints |
| Build and validation | `npm run verify` passed |
| Smoke | `npm run smoke` passed across 21 pages |
| Production | home popup shows the 15% offer; Terms show SPARKLE15; estimator still five conditions |

## Verified - 2026-10-30 operations, estimator UX and employee portal release

**Release:** `d36b478` on `main` (commits `674d5e4`, `56438ff`, `fa65708`, `19acb2b`, `11fbddb`,
`d36b478`). Cloudflare Pages deployment `7276be87-29eb-43f2-91be-add286f62c05` (source `d36b478`);
GitHub run `41147314266`. The previous checkpoint was `325e58c` / deployment
`39007f11-3db2-4ea6-aec1-0cf47d760b1b`.

**Scope:** final estimator action layout, unified consent styling, Step 3 photo enforcement,
in-place pricing updates instead of reveal replays, complete booking request management with
customer association and branded emails, gift-certificate administration with invoice-linked
redemption, the employee timekeeping portal and manager tools, and a real Stripe sandbox run.
No approved customer price, billing rate, discount, travel value or facility tier was changed.

**Database:** additive migrations `0011_booking_management_and_notifications.sql` and
`0012_employee_timekeeping.sql` were applied to production after a verified pre-migration export.
Production reports **12 migrations**, **60 tables** (including Cloudflare internal metadata) and
**0 foreign-key violations**.

**Tests (exact final code):**

| Check | Result |
| --- | --- |
| Unit suite | **711 tests: 710 passed, 1 pre-existing skip, 0 failed** |
| Browser suite | **188 passed, 0 failed** |
| Type check | `npm run check` 0 errors/warnings/hints |
| Build and validation | `npm run verify` passed (links, SEO, marketing/QR, GTM artifacts, checklist leaks) |
| Smoke | `npm run smoke` passed across 21 pages |
| Stripe sandbox | **23/23 real test-mode checks passed** (`npm run stripe:sandbox`) |

**Stripe sandbox (real test API, no live money):** test customer, attached `pm_card_visa`, invoice
finalisation and payment, invoice refund, saved-card SetupIntent and retrieval, off-session charge
and refund, administrative Checkout link, D1 reconciliation with duplicate rejection, administrative
refund, cash recording, webhook signature acceptance/tamper/wrong-secret rejection,
missing-authorization rejection, disabled off-session gate and synthetic customer cleanup.

**Production checks (read-only):**

| Check | Result |
| --- | --- |
| `/employee/` and `/employee/install/` | HTTP 200, manifest present, **noindex** |
| `/api/employee/me`, `/api/admin/timekeeping`, `/api/admin/requests`, `/api/admin/gifts` without a session | **401 rejected** |
| `/admin/` | HTTP 200; Forgot Password and password rules present |
| `/estimate/residential/` | HTTP 200; five conditions, no ten-hour dirt guide |
| Public Pay Now | `enabled: true`, `mode: "live"`, all readiness checks true |
| Google Calendar | connected, readable, `America/Chicago` |

**Not verified / gated:**

- Google Calendar **write** lifecycle: the owner token remains an encrypted Cloudflare secret and
  no owner session was supplied. Reads and availability are verified; run
  `node scripts/booking-live-test.mjs` from an owner terminal for the synthetic write test.
- A completed real **gift Checkout** and a real Stripe-delivered gift webhook. Gift issuance,
  activation, redemption, refund and void remain covered by the unit suite only.
- Employee portal activation for real staff: complete one supervised clock-in/out and approve the
  first timecard before relying on payroll totals.
- No real-money charge or refund was performed.

## Verified - 2026-10-30 owner access, five-condition estimator and recovery release

**Release:** `5525cd5` on `main` (code commits `c11a85c`, `26605b5`, `2ade072`, `af0ad1f`;
documentation `5525cd5`). Cloudflare Pages deployment
`c3cb64b0-6260-423a-be2b-19cffde55fd3` (source `5525cd5`) is active. The previous production
checkpoint was `d9c025a` / deployment `52d1f15a-c133-4099-95a8-732555fa5ed3`.

**Scope:** self-service administrator password recovery, owner-directed password rules (8
characters plus one special character), the five-condition estimator restoration, agreement review
packaging, admin manual, and verification tooling. No customer price, billing rate, discount,
travel value, facility tier, D1 schema, R2 ledger or Google Calendar configuration was changed.

**Local verification (exact final code):**

| Check | Result |
| --- | --- |
| Unit suite | **698 tests: 697 passed, 1 pre-existing skip, 0 failed** |
| Browser suite | **177 passed, 0 failed** |
| Type check | `npm run check` 0 errors, 0 warnings, 0 hints |
| Build + validation | `npm run verify` passed (links, SEO, marketing/QR, GTM artifacts, checklist leaks) |
| Smoke | `npm run smoke` passed across 21 pages |
| Pricing configuration | `config:validate` passed; automatic version unchanged |
| Pricing impact report | `npm run pricing:impact` completed for all four engines |
| Frozen 8,771-scenario comparison | 8,771 rows; 0 first-visit changes, 0 ongoing changes, 0 status changes, 0 hours changes |
| Independent recomputation | 8,726 scenarios recomputed by the final engine; **0 mismatches** (45 routed-travel fixtures excluded) |
| Config version | `2026-10-25.engine-calibration-supportive-tax.v1.186596024bedfeeb` (identical to the audit) |

**Production verification (read-only):**

| Check | Result |
| --- | --- |
| `/admin/` | HTTP 200; **Forgot Password?** present; password hints show 8 characters plus one special |
| `/api/admin/auth` | `configured: true`, `setupRequired: false` |
| `/api/admin/overview` without a session | **401 rejected** |
| `/estimate/residential/`, `/estimate/str/` | HTTP 200; five `condition` inputs; no ten-level dirt guide |
| `/estimate/commercial/`, `/estimate/church/` | HTTP 200; facility condition selector present |
| Public Pay Now readiness | `enabled: true`, `mode: "live"`, every readiness check true |
| Google Calendar | connected, readable, `America/Chicago`, `auto_confirm` |

**Not verified / blocked:**

- A real Stripe **test-mode** API run: no test-mode key is available locally. The harness is ready
  (`npm run stripe:sandbox`) and refuses live keys. No administrative billing gate was enabled.
- Google Calendar **write** lifecycle: the owner token is an encrypted Cloudflare secret and was not
  available to the local terminal. Reads, holds and availability are verified; the live write test
  remains an owner-run command (`node scripts/booking-live-test.mjs`).
- No real-money charge or refund was performed at any point.

See `docs/operations/STRIPE-SANDBOX-VERIFICATION.md`, `docs/operations/GOOGLE-CALENDAR-SETUP.md` and
`docs/operations/ADMIN-USER-GUIDE.md`.

## Verified - 2026-10-30 five-condition estimator release candidate (superseded by the release above)

**Status:** local release candidate; no push or production deployment was performed.

**Scope:** restored the original five-condition dropdown, corrected estimator display
and input-limit defects, and added the staffing/financial analysis package. No
customer price, rate, multiplier, promotion, travel or facility tier was changed.

- **Five conditions:** Residential and STR now show the original **Maintained,
  Average, Needs Attention, Heavy Buildup, Severe** choices; Severe keeps the
  personal-review gate. The ten-level dirt guide is no longer rendered. Historical
  dirt-level records remain readable through the legacy parser.
- **Specialty extras:** selecting a custom-quoted extra keeps the calculated base
  and priced extras visible but never presents the incomplete total as payable and
  never enables Pay Now.
- **Bundle display:** the customer now sees the discount actually applied; the
  Recurring Care bundle says it applies to ongoing visits when the first visit is
  the required Deep Cleaning.
- **Input limits:** STR beds align at 30 and commercial restroom fixtures align at
  40; classrooms use their own limit.
- **Quote stability:** all 8,771 original scenarios were rerun; every before/after
  first-visit and ongoing price is identical (0 changes).
- **Pay Now:** exact-address customer Pay Now remains available; no payment or
  live financial transaction was performed during verification.

| Check | Result |
| --- | --- |
| Unit suite | **690 tests: 689 passed, 1 pre-existing skip, 0 failed** |
| Browser regression | **172 passed, 0 failed** |
| Type check / build / validation | `npm run check` 0 errors/warnings/hints; `npm run verify` passed |
| Smoke | `npm run smoke` passed across 21 pages |
| Pricing validation | `config:validate` passed; automatic version unchanged |
| Before/after quote matrix | 8,771 matched scenario IDs; 0 price changes |
| Mobile/desktop | five-condition selector, final summary and Pay Now/Reserve flows exercised at desktop and phone widths |

## Verified - 2026-10-30 production operations admin release

**Release:** `cbd4b96`. Cloudflare Pages deployment
`b19620e8-2cc9-45fc-b046-f8aa3e8a1575`. GitHub run `41115145424`: `validate`, `browser` and the
Cloudflare Pages check succeeded.

- **D1:** remote `sparkling-standard-operations` (`82af5623-e4a0-48c5-b5da-b3aea5e84105`) received
  migrations `0001`-`0010`; pre/post exports were taken and the post-migration export restored
  independently with 53 tables, 10 migrations and no foreign-key violations.
- **Admin deployment:** production `/admin/` is noindex and loaded; `/api/admin/auth` reports the
  `DB` binding configured and no setup pending. Unauthenticated admin APIs return 401.
- **Owner:** `owner@sparkling-standard.com` was enrolled with the owner role. A one-time
  password-reset email was delivered through Resend; MFA enrollment remains owner-controlled.
- **Requests:** two legacy pending R2 requests were reconciled into D1 with their original
  references and locations; no customer/lead/gift/completed payment data existed to import.
- **Production UI:** owner login, overview, calendar/requests, leads, customers, recurring, jobs,
  finance, gifts, reports and settings were exercised at 1440 px and 390 px with no page errors or
  horizontal overflow.
- **Pay Now:** exact-address customer Pay Now remains visible after the `48930a0` correction; no
  payment or live financial transaction was performed during verification.

| Check | Result |
| --- | --- |
| Unit suite | **689 tests: 688 passed, 1 pre-existing skip, 0 failed** |
| Browser regression | **171 passed, 0 failed** |
| Admin tests | **15 passed** |
| Type check / build / validation | passed; admin boundary, headers, links and SEO passed |
| Remote D1 | 10 migrations, 54 tables including Cloudflare internal metadata, 0 FK violations |
| Production | admin and existing customer site verified |

## Verified - 2026-10-30 customer Pay Now address-preservation fix

**Release:** `48930a0`. Cloudflare Pages deployment
`c067b24b-968a-4fae-95c3-59925cef5fc2`. GitHub run `41088102492`: `validate`, `browser` and
the Cloudflare Pages check succeeded.

- **Cause:** `addressFinder.verifyAddress()` called `ensureManualMode()` before checking
  `manualConfirmed`. Every Step 1 Continue therefore reset the confirmed finder to `typing` and
  hid the confirmation card even though the address had been confirmed.
- **Fix:** an already-confirmed manual destination now returns `resolved` immediately, preserving
  the confirmed state, card and Pay Now eligibility through every step.
- **Production verification:** a live exact-address estimate at 390 px retained
  `data-state="confirmed"` after Continue and displayed the green
  **Pay Now and Reserve This Cleaning** action with the smaller Pay Later action.
- **Boundaries:** no pricing, discount, booking, Stripe or address-policy change. Approximate and
  street-level addresses remain reservation-only as before.
- **Focused regression:** desktop and mobile exact-address journeys now assert the confirmed state
  and visible Pay Now action; approximate-address and unverified-travel cases remain blocked.

| Check | Result |
| --- | --- |
| Unit suite | **674 tests: 673 passed, 1 pre-existing print-output skip, 0 failed** |
| Focused browser test | **4 passed** (desktop/mobile exact, approximate, unavailable travel) |
| Full release validation | type check, build, validation and smoke passed |
| Production | live at `48930a0`; exact-address Pay Now verified |

## Verified - 2026-10-29 final-page accordion and price-row correction

**Release:** `a042f83`. Cloudflare Pages deployment
`94eacf06-b4fa-4f3a-8ffc-21fbed688485`. GitHub run `40987304333`: `validate`, `browser` and the
Cloudflare Pages check succeeded. Production mobile and desktop final pages were re-checked after
deployment.

- **Add-ons accordion:** the six bundles and individual extras sit under the exact title
  **Bundle and Save With These Add-Ons**; its expandable behavior, prices and selections are
  unchanged.
- **Customer summary:** the selections that previously rendered as the "Cleaning Details" block
  below the price breakdown now live in a separate **Your Cleaning Details** accordion. It is
  collapsed by default, expands and collapses independently, and retains cleaning type, frequency,
  first visit, ongoing price, home details, dirt level, last clean, pets, extras, appointment,
  status, service address and travel.
- **Price breakdown:** removed the inherited two-column grid. Every financial item now occupies
  one full-width row with the label left and amount right: true deep-cleaning/base price, extras,
  **Rounded Down to Nearest $5**, discount, calibration, travel, sales tax and the first-visit
  total. Recurring first-visit and ongoing prices remain distinct.
- **Boundaries:** presentation only; no pricing mathematics, discount rules, tax, Stripe, booking,
  D1 or five-step behavior changed.

| Check | Result |
| --- | --- |
| Unit suite | **674 tests: 673 passed, 1 pre-existing print-output skip, 0 failed** (release branch) |
| Browser regression | **171 passed, 0 failed** (includes new accordion, single-column, 360/390/1440-width and recurring-price checks) |
| Type check / build / validation | passed; 205 files, 0 diagnostics; validation and smoke passed |
| Visual inspection | local mobile (390x844) and desktop (1440x1000) screenshots confirmed both accordions, one-row pricing and no horizontal overflow |
| Deployment | live at `a042f83`; production HTTP and rendered-page checks passed |

## Verified locally - 2026-10-29 secure operations admin overhaul

**Status:** local D1/admin implementation; **not deployed and not provisioned in production**. No
real customer data was copied into the local database.

- **D1 foundation:** migrations `0001`–`0007` define the cleaning-company schema, security seeds,
  branch scope, MFA/invitations/resets/settings, service catalog and cleaner field scope. All seven
  apply cleanly to local D1.
- **Authentication:** owner enrollment, PBKDF2-SHA-256 passwords, D1 sessions with hashed
  tokens/expiry/revocation, CSRF, durable login/setup rate limits, AES-GCM-encrypted TOTP secrets
  with one-time recovery codes, invitations/resets (optional Resend email), last-owner protection and
  audit history.
- **Authorization:** server-derived actor, permissions and branch scope on every admin endpoint;
  cleaner CRM access removed; private notes withheld from finance/cleaner roles.
- **Admin application:** overview, calendar/requests routed through the existing Google Calendar/
  resource engine, lead inbox with delivery-failure retry, customer/property CRM, recurring plans,
  team/jobs/checklists, invoices/manual payments/refunds/credits, gated Stripe invoice links and
  refunds, signed payment authorizations, saved-card setup/off-session code paths, unified gift
  redeem/void, reports, sessions, security settings and audit.
- **Lead persistence:** reservations are mirrored into D1 and `/api/lead` fails closed before
  notification when the database is configured but persistence fails. Failed notifications retain
  attempts/error state and can be retried from the admin.
- **Visual:** 390 px and 1440 px administrator and manager views verified; no page overflow,
  role-aware navigation/actions and mobile table containment.
- **Backup:** local D1 export restored **53 tables, 10 migrations, 2 synthetic administrators and a
  signed test authorization** with no foreign-key violations.
- **Not activated:** production D1/binding/backfill, live invoice payment links, saved cards,
  off-session charging, Stripe refund execution, unified gift adjustments, production calendar sync
  for D1 confirmations, operational settings screens and independent production backup drill.

| Check | Result |
| --- | --- |
| Unit suite | **689 tests: 688 passed, 1 pre-existing print-output skip, 0 failed** |
| Browser regression | **171 passed, 0 failed** |
| Admin tests | **15 passed** (migrations, auth, encrypted MFA, invitations/reset, CSRF, RBAC, branch scope, CRM, lead retry, scheduling, checklists, billing/idempotency, Stripe link/webhook reconciliation) |
| Type check / build / validation | passed; admin boundary and `_headers` validation passed |
| Production | unchanged at `48930a0`; no D1 provisioned and no admin work deployed |

## Verified - 2026-10-29 final checkout and payment-integrity release

**Release:** `c03394d`. Cloudflare Pages deployment
`7bcb95b4-cf86-46d2-91c6-b0605765c084`. GitHub run `40969672226`: `validate`, `browser` and the
Cloudflare Pages check all succeeded.

- **Final actions:** one green **Pay Now and Reserve This Cleaning** action and one smaller
  **Request to Reserve This Cleaning (Pay Later)** action; the duplicate in-form pay button is
  removed. Mobile keeps Back and both final actions in the fixed estimator bar.
- **Financial summary:** one vertical reconciliation of the true base/deep price, extras, rounding,
  the single discount, travel, tax and final total. Community Support sits immediately above the
  simplified Terms/Privacy acceptance.
- **Extras:** six bundles and individual extras live in a collapsed **Your Cleaning Details**
  accordion; its summary shows selected extras and updates immediately.
- **Confirmation policy:** paid, fully verified bookings auto-confirm (owner-approved
  `auto_confirm`); the hold must match the paid quote, server-derived photos must be complete, and
  any missing requirement leaves the booking visibly pending. Public copy, emails, receipts, FAQs,
  privacy and terms now state this one policy.
- **Integrity:** checkout persistence fails closed and expires an unrecorded Stripe session; photo
  status is derived from private R2; gift refunds/voids are blocked while a reservation is active;
  gift checkout has readiness, idempotency and durable attempt/terms records; booking-admin no
  longer accepts gift/photo tokens; day-lock takeover is ownership-safe; CSP/HSTS/frame/permissions
  headers are live.
- **D1 foundation:** `migrations/0001_operational_foundation.sql` defines 44 relational tables and
  was syntax-checked against in-memory SQLite. No D1 database is provisioned, no migration is
  applied and no `/admin` interface exists. See `docs/operations/ADMIN-DATA-FOUNDATION.md`.

| Check | Result |
| --- | --- |
| Unit suite | **674 tests: 673 passed, 1 pre-existing print-output skip, 0 failed** |
| Browser regression | **168 passed, 0 failed** in CI |
| Type check / build / validation | passed; smoke passed across 21 pages |
| Production headers | CSP, HSTS, X-Frame-Options, Permissions-Policy and nosniff confirmed |
| Live checkout / refund / gift purchase | not performed |
## Verified - 2026-10-29 dirt guide and estimator mobile navigation release

**Release:** `a6180a3`. Cloudflare Pages deployment
`9ca8b665-d615-457f-936a-30da7a856585`. GitHub run `40939327571`: `validate`, `browser` and the
Cloudflare Pages check all succeeded.

- **Ten-level dirt guide:** Condition & Frequency now requires one level from 1 (Disney Princess
  Clean) through 10 (Full Restoration Clean), each with a plain-English description. The guide is
  a presentation/input refinement of the existing five condition tiers:
  1–2 = maintained, 3–4 = average, 5–6 = needs attention, 7–9 = heavy, 10 = severe. Level 10 keeps
  the personal-review gate; levels 1–9 price through the approved labor multipliers.
- **One pricing path:** the submitted level is authoritative in browser calculation, server
  verification and owner notification. A conflicting submitted condition is ignored; malformed
  levels fail closed. Initial-visit condition still applies to the first recurring Deep Cleaning,
  while the ongoing visit continues to price at maintained condition.
- **Mobile navigation:** all four estimate forms no longer render the sitewide Call/Text/Estimate
  bar. Residential/STR show the wizard Back/Continue/Reserve actions; commercial/church show their
  fixed Back/Continue/Request actions. Step padding keeps the fixed bar clear of controls.
- **Validation:** Continue on an incomplete step opens the dirt guide when it is the first missing
  control, displays the red inline and summary errors, focuses the first invalid control and
  scrolls it into view without erasing answers.
- **Visual verification:** desktop and mobile screenshots confirmed the collapsed/expanded guide,
  selected summary/impact text, and the fixed mobile action bar; local browser checks covered
  390×844 and 1440×1000 viewports.

| Check | Result |
| --- | --- |
| Unit suite | **672 tests: 671 passed, 1 pre-existing print-output skip, 0 failed** |
| Browser regression | **167 passed, 0 failed** |
| Type check / build / validation | passed; smoke passed across 21 pages |
| Production route | `/estimate/residential/` 200 with `data-dirt-guide`; sitewide mobile bar absent |
| Live payment / gift purchase | not performed |

## Verified - 2026-10-29 progressive estimator, monthly recurring and address release

**Release:** `c79a1f6` (includes the `a84ae3b` address-suggestion dismissal hotfix). Cloudflare
Pages deployment `30a5943c-6761-476a-9949-31ea7bdcc663`. GitHub run `40925663035`: `validate`
(52 s) and `browser` (4 m 18 s) both succeeded; the Cloudflare Pages check succeeded.

- **Step 1 progressive reveal:** the appointment calendar is first; the period/time picker follows
  a selected date; the address card follows a selected time; city/state/ZIP follow street entry.
  Previously answered fields stay editable. Reveals smooth-scroll unless reduced motion is active;
  ordinary typing does not move the page.
- **Mobile Continue:** the action bar is fixed above the safe-area inset, and each wizard step
  reserves bottom padding so the final field is never covered. Validation still focuses the first
  invalid control.
- **Monthly recurring:** monthly is recurring for the required first Deep Cleaning, ongoing price,
  booking validation and service matrix. SPARKLE100 and the Recurring Care Bundle explicitly
  include weekly, biweekly and monthly; specialty/one-time services remain excluded.
- **Address correctness:** `regionFromLabel` parses provider labels defensively. Street-only rows
  render `(street only)`, never put a state or street in the city field, and leave city/ZIP blank
  until verified. The earlier MapMap wrong-street/wrong-state rejection remains in force.
- **Live production checks:** `/estimate/residential/` returned `200`; address stayed hidden after
  date selection and appeared after time; details appeared after street entry; the live
  `Jacks Branch Road, Florida, United States` suggestion displayed `(street only)` with city `""`,
  state `FL`, ZIP `""`; a resolved address opened the map and confirmation control; mobile
  `.wizard__nav` computed `position: fixed` at viewport bottom. A monthly journey reached the final
  step with the required Deep Cleaning acknowledgment and showed **First Visit - Deep Cleaning
  $335**, **ongoing monthly visits $260 each**, and frequency **Monthly**. No request was submitted,
  no lead was created and no payment occurred.

| Check | Result |
| --- | --- |
| Unit suite | **667 tests: 666 passed, 1 pre-existing print-output skip, 0 failed** |
| Browser regression | **164 passed, 0 failed** |
| Type check / build / validation | passed (0 errors); smoke passed across 21 pages |
| GitHub `validate` | passed (configuration, type check, unit, build, pricing impact, links/SEO/QR, smoke, testimonials, facts) |
| GitHub `browser` | passed |
| Cloudflare Pages | deployment succeeded |
| Live payment / gift purchase | not performed |

## Verified - 2026-10-28 scheduling, auth hardening and retention release

**Release:** `7352cf2` (owner-audit release code). Cloudflare Pages deployment
`2c4662db-3af5-4d97-96c9-bfbaa21ca03f`. GitHub run `40912669924`: `validate` and `browser` both
succeeded; Cloudflare Pages check succeeded.

- **Booking hold defect fixed:** the hold context key included the rotating quote reference. Crossing
  a minute boundary between slot selection and submission silently cleared the hold, so the request
  carried no hold. The key now depends only on duration, preferred date and destination; a pure
  regression test and the browser hold test pass. This was a real defect, not a test flake.
- **Distributed auth limits:** setup, login (per-IP and account-wide), recovery and reset now use
  durable conditional-write counters in the ledger instead of per-isolate `Map` state. Identifiers
  are hashed; raw IPs are not stored. Unit tests cover the window, concurrency, clearing and storage.
- **Financial page caching:** `public/_headers` sends `Cache-Control: no-store` and
  `X-Robots-Tag: noindex, nofollow` (plus `nosniff`/`no-referrer`) for `/gift-admin/*`,
  `/gift-certificates/redeem/*`, and both payment-result pages. Production `/gift-admin/` returned
  those headers on 2026-10-28.
- **Photo retention:** `.github/workflows/photo-cleanup.yml` runs daily and calls
  `POST /api/photo-cleanup?days=30`; it skips until the `PHOTO_OWNER_TOKEN` repository secret is
  present. An R2 lifecycle rule on `leads/` is documented as the zero-secret alternative. **No
  scheduled run or lifecycle execution has been observed yet**, so retention execution remains
  unverified.
- **Gift concurrency:** a simultaneous-redemption test proves the ETag/CAS path can spend a balance
  only once.
- **Owner enrollment:** Hayli reported successful enrollment; production `GET /api/gift-auth`
  returned `configured:true` on 2026-10-28. Backup-email delivery, verification and live recovery
  are still owner tests.

| Check | Result |
| --- | --- |
| Unit suite | **624 tests: 623 passed, 1 pre-existing print-output skip, 0 failed** |
| Browser regression | **156 passed, 0 failed** |
| Type check / build / validation | passed; 2,055 internal links |
| Production route | `/gift-admin/` 200 with no-store/noindex headers |
| Scheduled retention | prepared; not yet activated or observed |
| SMS recovery | research only; no provider purchased or integrated |

## Verified - 2026-10-28 gift activation and gift-admin enrollment fix

**Release:** `2e30e6c` (commits `f381b8c` gift-admin PBKDF2 fix and `2e30e6c` immediate gift
delivery with valid-from activation); Cloudflare Pages deployment
`350cf9d2-f9b7-481f-a2de-b3037fe611f7`. GitHub `validate` and `browser` jobs succeeded for run
`40778698577`; the Cloudflare Pages check succeeded.

- **Production enrollment defect:** `POST /api/gift-auth` setup returned HTTP 500 (Cloudflare 1101)
  because Workers WebCrypto rejects PBKDF2 above 100,000 iterations and the code used 210,000.
  New hashes use 100,000 iterations in the versioned `pbkdf2-sha256$<iterations>$<salt>$<hash>`
  format; older higher-cost hashes are recognized and upgraded after a supported login. Crypto
  failures return sanitized `auth_crypto_unavailable` (503) and write no admin record. Production
  `GET /api/gift-auth` still reports `configured:false`, so no administrator exists and first-run
  setup can be retried with the existing `GIFT_ADMIN_SETUP_CODE`.
- **Local Workers-runtime check:** `wrangler pages dev` (Workers runtime, local R2 binding and the
  production build) accepted first-run setup with HTTP 200, returned the enrolled session, rejected a
  wrong password with 401, accepted the correct password on login with 200, and reported
  `configured:true` afterwards. The runtime was stopped after the check.
- Gift purchases now deliver immediately after verified payment; a purchaser-selected valid-from
  date gates redemption at 12:00 AM America/Chicago. The scheduled-delivery processor, its GitHub
  workflow and durable delivery records are retired.
- Public `/terms/` and `/gift-certificates/` on production include the valid-from language
  (verified 2026-10-28 after deployment).

- Batch A: Tier B facility checkout rejected; facility/residential checkout requires a verified live
  route with positive driving duration; facility lead travel is server-owned; hold duration is
  configured; lead holds use the payment ledger binding.
- Mandatory customer email enforced in the lead relay, checkout, gift checkout and static fallback.
- Hayli-only `/gift-admin/` password login, PBKDF2 password hash, two-hour HttpOnly/Secure/
  SameSite=Strict session, CSRF, login rate limiting, audit records, backup-email verification and
  single-use recovery links. No legacy browser bearer token.
- Gift inventory/search/filter/pagination, redemption, unused refund/void, resend and activation
  status. The scheduled-delivery processor and its GitHub workflow were retired.
- 30-day customer-photo retention with photo/prefix scope, metadata sidecars, dry-run support and
  financial/legal record exclusion.
- Residential extras reduced 15% exactly once; exactly three eligible extras receive 20% off the
  reduced extras subtotal; residential condition/history penalties do not follow the ongoing
  maintenance rhythm; extras are the penultimate step and scheduling is one canonical step.

| Check | Result |
| --- | --- |
| Unit suite | **616 tests: 615 passed, 1 pre-existing print-output skip, 0 failed** (local `npm test`) |
| Browser regression | **156 passed, 0 failed** (local; booking-hold regression covered). The earlier one-off booking-hold failure was a real minute-boundary defect: the hold-invalidating key included the rotating quote reference, which silently discarded the hold. The key now depends only on duration, date and destination. |
| Type check / build / validation / smoke | passed |
| Production pages | home, residential estimate, `/gift-admin/`, privacy and sitemap return 200 |
| Production APIs | `/api/gift-auth` returns 200 `configured:false`; `/api/gift-admin` and photo cleanup unauthorised return 401 |
| Live admin setup/login | pending owner `GIFT_ADMIN_SETUP_CODE` + backup email |
| Live Stripe gift purchase/refund | not performed |

**Not yet live-tested:** Hayli's first-run password setup, backup-email delivery/verification,
password recovery, live Stripe gift purchase/refund, and the GitHub scheduled-delivery trigger.
No customer data, password, token or payment secret is recorded in this verification.
## Verified - 2026-10-28 Google Calendar booking activation

**Code:** `fcbbd98`; Cloudflare Pages deployment `6afb9c46-d22b-47cc-b8e9-620127a5154e`. Durable pending requests now survive hold expiry; a submitted appointment remains non-guaranteed until owner confirmation.
GitHub `validate`, `browser` and Cloudflare checks passed.

- All five production secrets are present (presence-only probe; no values exposed).
- OAuth refresh exchange succeeds; the connected calendar is **Sparkling Standard - Bookings**,
  timezone **America/Chicago**, event-read true.
- Production availability returned real slots for a 120-minute job in Central Time, including
  origin travel, 15-minute travel/job buffers and 24-hour notice.
- A real 20-minute hold was created; a second overlapping hold was rejected with HTTP 409.
- The customer booking picker rendered the real slots on desktop and mobile with no horizontal
  overflow, and the final summary offered Pay Now plus Reserve This Cleaning (Pay Later).
- Live screenshots: `docs/verification/6.9/live-booking-available-desktop.png`,
  `live-booking-hold-desktop.png`, `live-booking-available-mobile.png`.

Current settings are active: one crew, 8:00 a.m. - 6:00 p.m. Central, seven days, 24-hour notice,
15-minute buffers, 20-minute holds, `owner_approval`, `autoConfirmAllowed:false`.

**Pending request fix:** a submitted reservation now becomes a durable pending owner-review request separate from the 20-minute hold; it remains after hold expiry, does not block capacity, and confirmation revalidates the slot plus checks for an existing Sparkling event.\n\n**Not yet live-tested:** owner confirmation and Google Calendar event creation/cancellation. The
endpoint requires the private `BOOKING_OWNER_TOKEN`, which engineering cannot read; the flow is
covered by mocked integration tests. The calendar currently has zero jobs, so the owner must add
real jobs with full addresses before availability reflects live work.

| Check | Result |
| --- | --- |
| Unit suite | **574 tests: 573 passed, 1 pre-existing skip, 0 failed** |
| Browser regression | **151 passed, 0 failed** |
| Type check / build / validation / smoke | passed |
| Production booking status | enabled true; all five secrets present; connected; eventReadOk true |
| Production availability | real slots returned |
| Production hold/conflict | real hold 200; duplicate overlap 409 |
| Owner confirmation | implemented, mock-tested; live test pending private token |


## Verified - 2026-10-28 Initiative 6.9 deployment

**Release:** `4e28788`; Cloudflare Pages deployment `7f8a172c-18a9-43d0-9a4e-382094ba211d`.
GitHub `validate`, `browser` and Cloudflare Pages checks passed. Initiative 6.10 social
activation (`eb8b2bc`/`07360b7`) is preserved.

Implemented and deployed behind activation gates:
- Pay Now final-summary state fix: preliminary quotes show **Verify Address & Finalize Price**,
  verified quotes show Pay Now plus **Reserve This Cleaning (Pay Later)**. Regression test covers
  desktop and mobile.
- Google Calendar OAuth client, Central-Time/DST helpers, travel-aware availability, existing-job
  and buffer logic, `GET /api/availability`, durable R2 holds with per-day locks, owner
  confirmation/release, calendar event creation and a customer booking picker.
- Gift ledger (idempotent issuance, balance, partial redemption), automatic branded
  purchaser/recipient delivery, public balance lookup and owner-only admin API.

Activation status:
- Booking is **disabled** (`bookingConfig.enabled:false`); production returns
  `enabled:false, reason:"booking_not_enabled"` and renders no slots.
- Gift sales are **disabled**; the page remains request-only and no denomination is advertised.
- No live card charge, Stripe test-mode payment, real calendar connection or real gift purchase was
  performed.

| Check | Result |
| --- | --- |
| TypeScript diagnostics | `npm run check`: 0 errors (173 files) |
| Unit suite | **572 tests: 571 passed, 1 pre-existing skip, 0 failed** |
| Browser regression | **151 passed, 0 failed** (GitHub) |
| Production build / validation / smoke | passed |
| Pay Now readiness | 200; enabled true; mode live; all checks true |
| Booking gate | 200; enabled false; reason booking_not_enabled |
| Gift admin | 401 without owner token; gift balance returns 404 for unknown code |
| Live Pay Now evidence | `docs/verification/6.9/` |

**Known residuals:** Google Calendar credentials/dedicated calendar and approved gift denominations
were not supplied; Stripe test-mode credentials were not available; no live payment, calendar event
or gift fulfillment was exercised. The deployed code does not advertise unavailable functionality.


## Verified - 2026-10-28 Initiative 6.10 social platform activation

**Release:** `eb8b2bc`; Cloudflare Pages deployment `95b29d45-33fa-4fdf-a695-c058b53bdae2`.
GitHub `validate`, `browser` and Cloudflare Pages checks passed. Local work from Initiative 6.9
remains uncommitted and is not part of this deployment.

Owner-confirmed Instagram, YouTube and X URLs were added to `business.socials`. Twelve platforms
now render in Follow Us: Google Business Profile, Facebook, Nextdoor, Instagram, TikTok, YouTube,
Pinterest, Rumble, Gab, Parler, Locals and X. The icons are the existing official marks, 52 px
circular buttons, arranged 4 + 4 + 4 on desktop and mobile. All 12 URLs appear once in the
LocalBusiness `sameAs` structured data. Instagram, YouTube and X UTM placements remain prepared,
not placement-confirmed; the existing eight placements are unchanged.

| Check | Result |
| --- | --- |
| Type check / unit / build / validation | passed in GitHub `validate` |
| Browser regression | **150 passed, 0 failed** |
| Cloudflare Pages | deployment succeeded |
| Production links | 12 rendered; rows 4 + 4 + 4; Instagram, YouTube and X hrefs match the owner URLs |
| Structured data | 12 unique `sameAs` entries |
| Visual evidence | `docs/verification/6.10/` local and production desktop/mobile captures |


## Verified - 2026-10-27 Initiative 6.8 production deployment

**Audit:** `Aaron ss website audit.docx` (three pages, annotated screenshots).
**Start baseline:** `820ad19`; the verified 6.7 payment work was integrated first as `f111014`.
The 6.8 tree was verified locally before its release commit.

**Production:** code `6e36c95` and HEIC test-stability fix `9fe8764`; Cloudflare Pages deployments
`2a0d4f21-8eb8-49b0-b298-f086e3c7473b` and `4afab04f-9f97-47b5-bb2c-778aa7b6f745`. GitHub
`validate`, `browser` and Cloudflare checks passed on the final code/test commit.

| Check | Command | Result |
| --- | --- | --- |
| TypeScript diagnostics | `npm run check` | 158 files; 0 errors, 0 warnings, 0 hints |
| Unit suite | `npm test` | **548 tests: 547 passed, 1 pre-existing skip, 0 failed** |
| Browser regression | `npm run test:browser` | **148 passed, 0 failed** |
| Production build | `npm run build` | 28 pages; expected empty `proof` notice only |
| Static validation | `npm run validate` | 1,990 internal links across 28 pages; SEO, homepage, marketing/QR, GTM and checklist checks passed |
| Visual evidence | `docs/verification/6.8/` | Homepage/services desktop+mobile, corrected pricing badge, scripture, reveal/final estimate desktop+mobile, facility reveal/final, terms acceptance, terms page, gift page, footer verse |
| Pricing | unchanged | no rate, formula, minimum, discount, calibration factor or travel assumption changed |
| Transactional terms | server-enforced | missing/outdated acceptance rejected; current acceptance server-stamped and recorded in private R2 |
| Payment reliability | preserved | 6.7 verified-only checkout, durable idempotency, webhook claims and cancellation/status pages retained |
| Live payment / booking / gift sales | **not claimed** | no card charge, no calendar connection, no gift sale activation |

### Production live verification

| Check | Result |
| --- | --- |
| Live routes | Homepage, `/terms/`, `/privacy/`, four estimate routes, gift page, payment success and payment canceled all return 200 |
| Pay Now readiness | `GET /api/estimate-checkout` returns 200 with `enabled:true`, `mode:"live"` and all checks true |
| Homepage scripture | 1 Peter 4:10 and Proverbs 16:3 render; footer carries Matthew 5:16 |
| Estimate experience | `data-estimate-reveal`, `est-terms` and no `data-price-preview` in the live residential page |
| Terms | live page contains the three-business-day continuing-service right and no-expiration gift rule |
| Gift page | still `Online purchase is not open yet`; no sale is claimed |
| Payment-canceled page | 200 with `noindex` |

Implemented:

- Prices remain hidden while all preliminary estimate questions are answered (residential, STR and
  both facility engines); the shared branded reveal plays only at the final stage, then resolves to
  the full summary. Changing answers invalidates/recalculates the final result.
- The owner-supplied **two-of-four** Competitive Pricing badge is installed in the white-tile
  registry without changing the tile frame.
- Homepage service cards use one equal-height CSS grid (1/2/3 columns); no masonry/column height
  mismatch.
- Reusable KJV scripture component with verified verses on the homepage, About, service pages,
  Community Support, recurring, contact and footer. Register: `docs/design/SCRIPTURE-REGISTER.md`.
- Unchecked-by-default transactional terms acceptance on all four estimators and the gift form.
  Server validation, timestamp, version/policy id, acceptance id and private R2 record. Customer and
  owner records include the accepted version.
- Comprehensive public terms: booking/request distinction, Florida three-business-day continuing-
  service cancellation right, cancellation/access/condition reassessment (no unapproved fee),
  payments/refunds/chargebacks, damage/liability, safety, recurring, commercial/church, gift
  certificates (no expiration/post-sale fees), privacy, disputes and versioning.
- Research memorandum: `docs/legal/TERMS-RESEARCH.md` (primary sources, implications, uncertainties,
  attorney-review gates).
- Business timezone documented as `America/Chicago` in scheduling config and both scheduling forms.
- Gift terms prohibit expiration and post-sale fees; sales remain disabled pending owner-approved
  denominations, redemption ledger/fulfillment and legal review.

Known residuals at this checkpoint:

- **Live calendar booking is not implemented or connected.** No calendar authorization, existing job
  schedule or crew roster exists, so no honest availability could be displayed. The site continues
  to collect a preferred date as a request; it does not claim a confirmed slot. Setup/blockers:
  `docs/launch/OWNER-INPUT-REQUIRED.md` B1G��B6 and `docs/operations/BOOKING-ARCHITECTURE.md`.
- **Gift sales remain disabled.** No owner-approved denominations were supplied, and the durable
  issuance/redemption activation is not complete.
- No new cancellation/reassessment fee was activated; the owner and a Florida-licensed attorney must
  approve a written fee schedule before one can be published or charged.
- No live Stripe card charge or test-mode transaction was performed in this initiative.
- Deployment and production checks are recorded in the release closeout after the push.


## Verified - 2026-10-27 Initiative 6.7 payment reliability (local, pending deployment)

**Baseline:** `820ad19`. The working tree contains the 6.7 payment-reliability changes; they are
not reset or overwritten by Initiative 6.8. Local verification after the final retry/cancellation
fixes:

| Check | Command | Result |
| --- | --- | --- |
| TypeScript diagnostics | `npm run check` | 152 files; 0 errors, 0 warnings, 0 hints |
| Unit suite | `npm test` | **543 tests: 542 passed, 1 pre-existing skip, 0 failed** |
| Browser regression | `npm run test:browser` | **148 passed, 0 failed** |
| Pay Now targeted | `node --test tests/estimate-checkout.test.ts` | 12/12 passed |
| Webhook targeted | `node --test tests/payment-webhook.test.ts` | passed |
| Production build/validation/live payment | pending | final 6.8 validation and deployment |

Implemented: readiness checks for key, webhook secret/endpoint, notifier, ledger and mode;
verified-only checkout; explicit `quote_changed` acceptance; SHA-256 checkout idempotency with R2
session reuse; durable webhook event claims; retryable paid notifications; preserved gift
fulfillment; safe cancellation page; verified payment-status states; and no duplicate lead on a
payment retry. Production live payment is **not claimed verified**; no live card charge or
Stripe test-mode transaction was performed.


What has actually been verified, what has not, and the exact commands. Never report partial
work as complete; update this file when verification runs.

## Verified - 2026-10-27 Initiative 6.6 production deployment

**Live branch/commit:** `main` at `0b907d4`. **Cloudflare Pages deployment:**
`26e3b9f8-7665-426f-8687-7f171588c865`. GitHub `validate`, `browser` and Cloudflare
Pages checks all completed successfully. **Baseline:** `5d8cd44`. **Audit:** the 13-page
`sswebsiteaudit.docx`. Full change table and screenshots: `docs/verification/6.6/README.md`.

Implemented: homepage value/banner/verse/CTA corrections; the approved Our Values and Community
Support copy; Deep Cleaning and Move-in/Move-out scope changes; the move-in/out icon; FL/AL-only
state selection with Georgia coming soon; GPS loading/busy state; exact address-failure copy;
optional facility ZIP after a confirmed location; centered commercial/church intros; simplified
confirmation/travel/scheduling copy and human-readable drive duration; Service Area wording; three
owner-approved add-on bundles; and a server-verified Stripe **Pay Now** path alongside reservation
without upfront payment. Custom/range/custom-review quotes remain reservation-only. Private legal
records were organized in the master archive, not this repository.

| Check | Command | Result |
| --- | --- | --- |
| TypeScript diagnostics | `npm run check` | 148 files; 0 errors, 0 warnings, 0 hints |
| Functions TypeScript | `npx tsc --noEmit` | 0 errors |
| Production build | `npm run build` | 27 pages; config prebuild passed |
| Unit suite | `npm test` | **531 tests: 530 passed, 1 pre-existing skip, 0 failed** |
| Browser regression | `npm run test:browser` | **146 passed, 0 failed** |
| Static validation | `npm run validate` | 1,855 internal links; all checks passed |
| Smoke | `npm run smoke` | 21 pages passed |
| PENDING / fake testimonials / facts | `npm run pending`, `npm run testimonials`, `npm run audit:facts` | all passed |
| Configuration | `npm run config:validate` | `2026-10-25.engine-calibration-supportive-tax.v1.d2374591a95ad4cc` |
| Pricing impact | `npm run pricing:impact` | four factors `1.00`; bundle savings shown; no base price change |
| Visual evidence | `docs/verification/6.6/` | desktop/mobile review completed |

### Production live verification

| Check | Result |
| --- | --- |
| Live routes | Homepage, `/deep-cleaning/`, `/service-area/` and `/estimate/payment-success/` return 200 |
| Homepage copy | **Our Values**, **Is your space ready to sparkle?**, Galatians 5:13, Colossians 3:23 and GǣThose with DisabilitiesGǥ present; Southern Hospitality/Bible Belt absent |
| Deep Cleaning | **What a Deep Clean Is** present; the removed scope/'Prefer to ask first?'/'Anyone who wants to see' blocks are absent |
| Service Area | **care and consideration** present; the audited map/coverage claims absent |
| Residential estimate | GǣNo two homes are the sameGǥ present; old GǣCustom confirmation requiredGǥ absent |
| Payment success page | 200 with `noindex, nofollow`; excluded from the 21-URL sitemap |
| Photo intake | `/api/photo-upload` returns `enabled:true` |
| Pay Now configuration | `/api/estimate-checkout` returns `{ok:true,enabled:false}` because the Stripe runtime secret is not configured; the reservation path remains live |
| GitHub / Cloudflare | `validate`, `browser` and Cloudflare Pages checks passed |

**Known residuals:** Pay Now is implemented and verified locally but **not live**: production has no
`STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET`, so the button is honestly hidden and the configuration
probe reports disabled. The owner must add both Cloudflare secrets and complete a Stripe test-mode
checkout before claiming live online payment. No live card charge or live lead submission was made.
GTM Version 5 church/promotion event receipt still needs DebugView/Realtime confirmation. The
private legal archive is outside Git.

## Verified - 2026-10-26 Initiative 6.5 production deployment

**Live branch/commit:** `main` at `298c1df` (code release; documentation closeout follows).
**Cloudflare Pages deployment:** `f9b4f61a-58d1-4ff3-8535-c375af8789fc`. GitHub `validate`,
`browser` and Cloudflare Pages checks all completed successfully.

This release makes routine estimator pricing edits safe from GitHub: central validation with
actionable errors, a `config:validate` pre-build gate that blocks invalid Cloudflare deployments,
automatic deterministic effective-pricing versioning, configuration-derived tests, fixed-reference
arithmetic tests and a four-engine pricing impact report. All four calibration factors remain
`1.00`; no rate, formula, minimum, discount, add-on or travel assumption was repriced.

### Predeployment verification

| Check | Command | Result |
| --- | --- | --- |
| TypeScript diagnostics | `npm run check` | 0 errors, 0 warnings, 0 hints (144 files) |
| Production build | `npm run build` | 26 pages + sitemap; configuration prebuild passed |
| Unit suite | `npm test` | **522 tests: 521 passed, 1 pre-existing skip, 0 failed** |
| Browser regression suite | `npm run test:browser` | **136 passed, 0 failed** |
| Static validation | `npm run verify` | 1,798 internal links; SEO, homepage copy, marketing/QR, GTM and checklist checks passed |
| Smoke test | `npm run smoke` | 21 required pages passed |
| PENDING / fake-testimonial / fact audit | `npm run pending`, `npm run testimonials`, `npm run audit:facts` | all passed |
| Calibration | `npm run commercial:calibration`, `npm run calibration:report` | 26 commercial + 20 church scenarios; exact discount reconciliation |
| Pricing impact | `npm run pricing:impact -- --compare HEAD` | all representative totals unchanged; four calibration factors `1.00` |
| Owner-edit simulations | `docs/verification/6.5/README.md` | commercial factor and six other valid edits passed tests; invalid factor rejected; all temporary values restored |
| Final configuration version | `npm run config:validate` | `2026-10-25.engine-calibration-supportive-tax.v1.6df62617cd8e1616` |

### Production live verification

| Check | Result |
| --- | --- |
| Live routes | `/`, all four estimate routes, `/supportive-home-cleaning/` and `/church-cleaning/` return 200 |
| Content tokens | No unresolved `{{...}}` pricing tokens on live pages; Community Support and church percentages render |
| Photo intake | `GET /api/photo-upload` returns 200 with `enabled:true` |
| Live reachability | `node scripts/live-check.mjs https://sparkling-standard.com` passed with 0 warnings |
| GitHub / Cloudflare | `validate`, `browser` and Cloudflare Pages checks completed successfully |
| Pricing | No production rate, formula, minimum, discount or travel change; all calibration factors `1.00` |

**Known residuals:** Cloudflare's build gate validates owner pricing configuration before Astro
builds; it does not run the browser suite, and GitHub browser checks run in parallel. A valid
configuration with a browser-only regression could therefore deploy before the browser check
completes. GitHub `browser` is the regression gate for that class of issue. GTM Version 5
church/promotion event receipt still needs DebugView/Realtime confirmation; no live lead-email
submission was made for this release; production R2 signed-link retrieval was not independently
tested locally. The documentation closeout commit follows this code release.
## Verified - 2026-10-25 Initiative 6.4 production deployment

**Live branch/commit:** `main` at `685031d` (code release; documentation closeout follows).
**Cloudflare Pages deployment:** `f9dea1a0-5b55-4cd8-b09e-18efae73c68a`. GitHub `validate`,
`browser` and Cloudflare Pages checks all completed successfully.

This release completes the seven-page owner audit: the service-area map expands to 18 Census
counties with green/yellow/neutral policy colours and GǣGulf Of AmericaGǥ; white-tile canvas margins
are cropped without double-framing; icon 08 becomes reading glasses and icon 17 red/white/blue
community artwork; the footer gets four contact actions and the exact review invitation; founder,
Bible Belt, Southern Hospitality and Deep Cleaning copy are corrected; values are centered;
Service Area and FAQ appear in both navigation layers; the public program is **Community Support
Cleaning**; and the single global factor is replaced by four independent calibration factors.
No pricing rate, formula, minimum, discount or travel assumption was changed; all four factors are
`1.00`.

### Predeployment verification

| Check | Command | Result |
| --- | --- | --- |
| TypeScript diagnostics | `npm run check` | 0 errors, 0 warnings, 0 hints (140 files) |
| Production build | `npm run build` | 26 pages + sitemap; only the expected empty `proof` notice |
| Unit suite | `npm test` | **500 tests: 499 passed, 1 skipped, 0 failed** |
| Browser regression suite | `npm run test:browser` | **136 passed, 0 failed** |
| Static validation | `npm run verify` | 1,798 internal links across 26 pages; SEO, homepage copy, marketing/QR, GTM and checklist checks passed |
| Smoke test | `npm run smoke` | 21 required pages passed |
| PENDING / fake-testimonial / fact audit | `npm run pending`, `npm run testimonials`, `npm run audit:facts` | all passed |
| Calibration | `npm run commercial:calibration`, `npm run calibration:report` | 26 commercial + 20 church scenarios; church exact cents; factors 1.00 |
| Visual evidence | `docs/verification/6.4/` | 17 current captures plus the owner-audit map before image |

### Production live verification

| Check | Result |
| --- | --- |
| Homepage content | Bible Belt/Southern Hospitality and GǣThe founder of Sparkling StandardGǥ present; no GǣSupportive HomeGǥ copy |
| Header | Service Area and FAQ visible at 1024/1440; both exposed in the open 390 px mobile menu |
| Footer | Four contact actions in order; exact review sentence; 24 px reading-glasses vector |
| Service-area map | 2 core + 2 arrangement counties, 18 desktop labels, GǣGulf Of AmericaGǥ; zero visible county labels and zero overflow at 390 px |
| Community Support | `/supportive-home-cleaning/` returns 200, Community Support title/breadcrumb, old public name absent |
| Estimator routes | `/estimate/residential/`, `/estimate/str/`, `/estimate/commercial/`, `/estimate/church/` all return 200 |
| Photo intake | `GET /api/photo-upload` returns 200 with `enabled:true` (6 photos, 8 MiB each, 32 MiB total) |
| GitHub / Cloudflare | `validate`, `browser` and Cloudflare Pages checks completed successfully |

**Known residuals:** GTM Version 5 church/promotion event receipt still needs DebugView/Realtime
confirmation; production R2 signed-link retrieval was not independently tested locally; no live
lead-email submission was made for this release (the owner photo inbox path remains owner-confirmed).
The documentation closeout commit follows this code release.

## Verified - 2026-10-25 Initiative 6.3 production deployment

**Live branch/commit:** `main` at `911b5aa` (code release; documentation closeout follows).
**Cloudflare Pages deployment:** `1b1a854c-4cec-433b-b02d-0daefa012101`. GitHub `validate`,
`browser` and Cloudflare Pages checks completed successfully.

The release installs the owner's 17 white-tile icons, removes the GPS helper paragraphs from every
estimator form, centralizes owner-editable estimator values under `src/config/estimators/`, adds
the Owner Control Center/Operations Manual and completes repository and local-master organization.
**No pricing value, formula, minimum, discount, calibration or production assumption was changed.**

### Predeployment verification

| Check | Command | Result |
| --- | --- | --- |
| TypeScript diagnostics | `npm run check` | 0 errors, 0 warnings, 0 hints (140 files) |
| Production build | `npm run build` | 26 pages + sitemap; only expected empty `proof` notice and lazy MapLibre chunk warning |
| Unit suite | `npm test` | **499 tests: 498 passed, 1 skipped, 0 failed** |
| Browser regression suite | `npm run test:browser` | **131 passed, 0 failed** |
| Static validation | `npm run verify` | **1,720 internal links** across 26 pages; SEO, homepage copy, marketing/QR, GTM and checklist checks passed |
| Smoke test | `npm run smoke` | 21 required pages passed |
| PENDING / fake-testimonial / fact audit | `npm run pending`, `npm run testimonials`, `npm run audit:facts` | all passed |
| Pricing parity | `tests/estimator-config-integrity.test.ts` + full unit suite | all owner rates, labour units, factors, discounts, travel, tiers and limits unchanged |
| Calibration | `npm run commercial:calibration` / `npm run calibration:report` | 26 commercial + 20 church scenarios; exact discount reconciliation |
| Visual evidence | `docs/verification/6.3/` | 11 screenshots including before/after location helper and the labeled 17-icon inventory |

The internal quote preview still returns the same representative figures (for example, 3/2 1600 sqft
one-time at **$270** and biweekly at **$335**, before add-ons), confirming the organizational refactor
did not reprice the company.

### Production live verification

| Check | Result |
| --- | --- |
| Cloudflare deployment | `1b1a854c-4cec-433b-b02d-0daefa012101` G�� successful |
| Homepage white-tile icons | 6 service, 4 value, 5 community-list, 1 review and 1 community-support icon rendered; retired SVG count 0 |
| Competitive Pricing | Exact four-dollar-sign tile present in the trust banner |
| Location helper | No Gǣphysically at the propertyGǥ or facility helper text on any estimator; location button remains |
| Supportive Home | Five eligibility icons and the GǣOther eligible community membersGǥ card present |
| Reviews | Authentic review carousel and Read Our Reviews icon present; Google CTA intact |
| Photo upload | `GET /api/photo-upload` returns 200 with `enabled:true`; R2/Resend path unchanged |
| Live reachability | `node scripts/live-check.mjs https://sparkling-standard.com` passed with 0 warnings |
| Console/page errors | None observed on the live homepage and residential/supportive checks |

**Known residuals:** GTM Version 5 church/promotion event receipt still needs DebugView/Realtime
confirmation; production R2 signed-link retrieval was not independently tested locally. The owner's
local master directory is outside Git and is intentionally not deployed. Pricing is unchanged.

## Verified - 2026-10-25 audit-correction production deployment

**Live branch/commit:** `main` at `13fa860` (preceded by `3abf2a9`). **Cloudflare Pages
deployment:** `29c28a52-9669-43e5-9f65-72890d4cc4e8`. GitHub `validate`, `browser` and Cloudflare
Pages checks completed successfully. Documentation closeout follows this code release.

The release adds the sixth core service card (Church Cleaning), the Community Support spotlight,
centered Google-gold review stars with bottom-anchored names, the footer magnifying-glass icon and
the concise contact privacy note. Pricing, estimator mathematics, R2 photo storage and Resend
attachment delivery were not changed.

### Predeployment verification

| Check | Command | Result |
| --- | --- | --- |
| TypeScript diagnostics | `npm run check` | 0 errors, 0 warnings, 0 hints (139 files) |
| Production build | `npm run build` | 26 pages + sitemap; only the expected empty `proof` notice and lazy MapLibre chunk-size warning |
| Unit suite | `npm test` | **489 tests: 488 passed, 1 skipped, 0 failed** |
| Browser regression suite | `npm run test:browser` | **129 passed, 0 failed** |
| Static validation | `npm run verify` | 1,675 internal links across 26 pages; SEO, homepage copy, marketing/QR, GTM and checklist-leak checks passed |
| Smoke test | `npm run smoke` | 21 required pages passed |
| PENDING-fact gate | `npm run pending` | no PENDING placeholders across 30 built files |
| Fake-testimonial gate | `npm run testimonials` | passed |
| No-fabrication audit | `npm run audit:facts` | no unsupported factual claims |
| Visual evidence | `docs/verification/6.2/audit-2026-10-25` | 12 Chromium captures at 1440, 1024, 820 and 390 px |

### Production live verification

| Check | Result |
| --- | --- |
| Cloudflare deployment | `29c28a52-9669-43e5-9f65-72890d4cc4e8` G�� successful |
| Homepage | HTTP 200; **six service cards**, Church card with representative photo and `/church-cleaning/` CTA |
| Community Support | Heading, four eligibility groups and `/supportive-home-cleaning/` CTA present on desktop and phone; no page or panel overflow at 390 px |
| Review cards | Three authentic reviews; stars computed as Google gold `rgb(251, 188, 4)`; names first-name only |
| Footer | Read Our Reviews renders the search/magnifying-glass icon; Leave Us a Review unchanged |
| Contact | The analytics sentence is absent; GǣBy sending this message you agree to our privacy policy.Gǥ and the policy link remain |
| Church page | `/church-cleaning/` HTTP 200 with the expected title and heading |
| Photo upload | `GET /api/photo-upload` returns `200` with `enabled:true`, 6 photos, 8 MiB each, 32 MiB total |
| Live reachability | `node scripts/live-check.mjs https://sparkling-standard.com` passed with 0 warnings |
| Owner photo inbox | **Owner-confirmed**: actual customer-photo attachments reach the business inbox (2026-10-25) |

## Verified - 2026-10-25 Initiative 6.2 production deployment

**Live branch/commit:** `main` at `e635d7f` (fast-forwarded from `af46db4`; previous 6.2 commits
`5919cbc` and `f3ed6f7`). **Cloudflare Pages deployment:** `877a241a-863b-423b-875b-1284182dcd39`
(check run completed successfully). GitHub `validate`, `browser`, and Cloudflare Pages checks all
completed successfully.

### Predeployment verification

| Check | Command | Result |
| --- | --- | --- |
| TypeScript diagnostics | `npm run check` | 0 errors, 0 warnings, 0 hints (139 files) |
| Production build | `npm run build` | 26 pages + sitemap; only the expected empty `proof` collection notice and lazy MapLibre chunk-size warning |
| Unit suite | `npm test` | **489 tests: 488 passed, 1 skipped, 0 failed**; the skip is the print-output test when no print build exists |
| Browser regression suite | `npm run test:browser` | **124 passed, 0 failed** (includes photo intake) |
| Static validation | `npm run verify` | 1,670 internal links across 26 pages; SEO, homepage copy, marketing/QR, GTM artifacts and checklist-leak checks passed |
| Smoke test | `npm run smoke` | 21 required pages passed |
| PENDING-fact gate | `npm run pending` | no PENDING placeholders across 30 built files |
| Fake-testimonial gate | `npm run testimonials` | passed |
| No-fabrication audit | `npm run audit:facts` | no unsupported factual claims |
| Facility calibration | `npm run commercial:calibration` / `npm run calibration:report` | **26 commercial + 20 church** scenarios; exact discount/reconciliation |
| Owner attachment email | `tests/owner-email.test.ts`, `tests/photo-intake.test.ts` | attachment splitting, Resend shape, retries/idempotency, partial/failure fallback |

### Production live verification

| Check | Result |
| --- | --- |
| Cloudflare deployment | `877a241a-863b-423b-875b-1284182dcd39` G�� successful |
| `/api/photo-upload` | **enabled:true**, max 6, max 8 MiB/file, 32 MiB total |
| Private R2 upload | Real JPEGs stored; returned opaque keys under `leads/2026/10/...` |
| Owner attachment delivery | A production lead with 2 JPEGs and a facility estimate with 1 JPEG both returned **`photoDelivery:"attached"`**; Resend accepted the messages |
| iPhone HEIC | Production `/estimate/commercial/` converted and uploaded the CC0 HEIC fixture as a JPEG |
| Live engine pages | `/estimate/`, `/estimate/residential/`, `/estimate/str/`, `/estimate/commercial/`, `/estimate/church/` all returned 200 with initialized forms and no page errors |
| Live pricing | Commercial 2,000 sqft = **$125.00**; Church 4,000 sqft = **$130.50** (10% exact) |
| Live reachability | `node scripts/live-check.mjs https://sparkling-standard.com` passed with 0 warnings; travel configured and lead function validating |
| Owner inbox attachments | **Owner-confirmed 2026-10-25** G�� actual customer-photo attachments reached the business inbox |

**Known residuals:** GTM Version 5 is owner-reported; live receipt of the church/promotion events
is not yet fully proven. The owner confirmed actual customer-photo attachments reach the business
inbox (2026-10-25). R2 signed-link retrieval in production was not independently tested because the
owner token is not available locally (the email links and local signed-link tests were
generated/successful). Commercial/church pricing is initial-calibrated; actual job hours remain a
quality check.

## Verified - 2026-10-21 owner-decision implementation

| Check | Command | Result |
| --- | --- | --- |
| TypeScript diagnostics | `npm run check` | 0 errors, 0 warnings, 0 hints |
| Production build | `npm run build` | 21 pages + sitemap, no errors |
| Unit suite | `npm test` | 364 passed, 1 intentional skip, 0 failed |
| Browser regression suite | `npm run test:browser` | 87 passed, 0 failed |
| Static validation | `npm run validate` | 1,202 internal links, SEO, marketing/QR, GTM artifacts and internal-checklist checks passed |
| Smoke test | `npm run smoke` | 17 pages passed |
| PENDING-fact gate | `npm run pending` | no PENDING placeholders across 25 built files |
| No-fabrication audit | `npm run audit:facts` | no unsupported factual claims; 11 context-review terms are negative/exclusion language |
| Brand and policy copy | Built HTML inspection | Sparkling Standard brand; circular logo; new slogan; legal entity Sparkling Standard LLC in schema/footer; no customer-facing "Cleaning Co." |
| Terms and STR policy | Built HTML inspection | Residential payment upon completion; commercial Net 15; no standard cancellation fee; 24-hour satisfaction report; no retained physical keys; written photo consent; STR same-day case-by-case and no automatic laundry premium |
| Analytics | Production browser check | GTM and GA4 load only after consent; `page_view` observed; no pre-consent Google requests |
| IndexNow | `npm run indexnow` | Canonical URL submission verified after deployment; a successful request does not guarantee indexing |

## Verified (October 2026, branded pre-launch build)

Recovery note: this work was verified in the recovered standalone repository
(`Sparkling-Standard-Cleaning`) cloned from the original development directory with full history.
Windows clones must have `core.autocrlf=false` (or honour the committed `.gitattributes`) G�� the
generated marketing documents are byte-compared by validation.

| Check | Command | Result |
| --- | --- | --- |
| TypeScript diagnostics | `npm run check` | 0 errors, 0 warnings, 0 hints |
| Production build | `npm run build` | 18 pages + sitemap, no errors |
| Estimator unit tests | `npm test` | Runs the full unit suite in one command (estimator anchors, frequencies, add-ons, minimums, travel, thresholds, malformed input, address ranking, quote verification, promotion engine, Pages Functions) G�� the exact current count is re-run and recorded at every change, never carried over |
| Internal links | `npm run links` | 982 links across 18 pages, all resolve |
| SEO checks | `npm run seo` | unique titles/descriptions across 18 pages, canonicals, robots, JSON-LD, sitemap |
| Marketing registry + QR decode | `npm run marketing:verify` | registry valid, docs in sync, 13 QR asset groups decode-verified against `https://sparkling-standard.com` URLs |
| Internal checklist leak check | `npm run validate` | 2 internal checklists verified absent from public build |
| Static smoke test | `npm run smoke` | 17 required pages, layout shell, estimate flow structure, form variants |
| Fake-testimonial detector | `npm run testimonials` | clean |
| No-fabrication audit | `npm run audit:facts` | no unsupported claims |
| PENDING-fact gate | `npm run pending` | **passes** G�� approved facts (name, domain, phone, email) are in source; no placeholders in the build |
| JSON-LD PENDING guard | `npm run pending` (extended) | verified with a positive control: the pre-fix build failed with "JSON-LD contains a PENDING value"; passes after filtering unconfirmed social URLs |
| Preview noindex behavior | `PUBLIC_PREVIEW_MODE=true npm run build` + `robots.txt` | verified: `noindex, nofollow`, `Disallow: /` |
| Production robots behavior | default build | verified: `Allow: /` + sitemap at the real domain |
| Brand asset regeneration | `node scripts/generate-brand-images.mjs` | favicons, apple-touch-icon, icon-512, OG image regenerated with the confirmed name and tagline |
| Design tokens applied | `src/styles/global.css` imports `tokens.css` | **fixed a pre-existing defect**: tokens were never imported, so the whole design system was undefined in every previous build. Verified in the built CSS and in computed styles (footer background `rgb(48,36,41)`, body font "Nunito Sans"). |
| Browser layout pass (Playwright, real Chromium) | 15 pages +� 360/768/1440 = 45 combinations | 0 horizontal overflow, 0 console errors, 0 missing H1s, no PENDING text; sticky mobile action bar visible; `tel:+18504268479` present; 0 `sms:` links while SMS is unverified |
| Accessibility scan (axe-core, WCAG 2.0/2.1/2.2 A+AA) | 15 pages at 360 px | **0 violations**. Fixed: touch-target sizes in footer/standalone links and footer-tagline color contrast found in earlier scans. |
| Estimator flow (real browser) | 3/2 1600 sq ft, maintained, biweekly, ZIP 32503 | completes the wizard; live range `$235 G�� $285` shown before submission; matches the internal labor model |
| Estimator out-of-area behavior | same flow with ZIP 90210 | "Custom confirmation required" with an honest explanation G�� never a fake price |
| Estimator draft persistence | reload mid-flow | **Intentionally none**: every visit/reload/back-forward starts a fresh blank estimate. Estimated answers are never stored in localStorage; only a per-session travel cache and the consent/attribution keys exist (browser test asserts the fresh start). Earlier documentation claiming draft restore was stale and has been corrected |
| Estimator fail-safe travel lookup | static preview (`/api/travel` 404) | falls back to zone-based travel without breaking the estimate G�� expected until Cloudflare Pages Functions run in deployment |
| Header reflow | 960/1024/1152/1280/1440 px | wordmark never truncated; navigation reflows; phone button hidden only in the 960G��1088 px band where it cannot fit (number remains in mobile menu, footer and contact surfaces) |
| Deployment configuration package | `npm run deploy:secrets` with dummy values + `git check-ignore` | generates the git-ignored `deploy/secrets.env` in the `wrangler pages secret bulk` format; missing required keys exit non-zero; the ignore rules were verified |
| Operations documentation | `docs/OPERATIONS-HUB.md`, `docs/operations/PLATFORM-STATUS.md`, `docs/operations/AUTOMATION-REGISTER.md` | created as the single entry point, the only platform-status register, and the automation inventory |

## Verified G�� live production audit (2026-10-01)

Production: `https://sparkling-standard.com` (Git-connected Cloudflare Pages project;
commit check-runs and deployed bundle hashes verified).

| Check | Method | Result |
| --- | --- | --- |
| Page availability | HTTP + Playwright over 15 pages | all `200`; no console errors; no horizontal overflow at 360 px |
| Canonicals + robots | live HTML inspection | every page `index, follow` with self-referencing canonical; `robots.txt` `Allow: /` + sitemap. `PUBLIC_PREVIEW_MODE` is NOT set |
| Accessibility | axe-core WCAG 2.0/2.1/2.2 A+AA at 360 px | 0 violations on home, estimate, contact |
| Mobile action bar + contact | Playwright | sticky bar visible; `tel:+18504268479` correct; SMS enabled (`business.flags.smsEnabled: true`, owner-verified) so the text link is present |
| Consent behavior | Playwright | consent banner shown until a choice is made; GTM (`GTM-KSQ26HMG`) loads only after explicit analytics consent; no analytics request before it. Umami has no ID configured and does not load. The container's GA4 tags are prepared for owner import (`docs/analytics/GTM-CONTAINER-SETUP.md`) |
| Core Web Vitals (lab) | Chromium, 1.6 Mbps / 150 ms RTT / 4+� CPU | home LCP 1.65 s / CLS 0.038; estimate LCP 1.37 s / CLS 0; contact LCP 1.26 s / CLS 0 (targets: LCP G�� 2.5 s, CLS G�� 0.1 G�� met). INP not measurable without interaction; recorded as unreported |
| `/api/travel` | live POST | deployed and verified (`method: route, verified: true` with the configured origin) |
| `/api/lead` | live POST (invalid payload, then valid test) | deployed, validating (`400` on bad input), and delivering via the server relay; owner-confirmed inbox delivery (2026-10-02) |
| Authorized test submission | live contact form, clearly marked test | delivered; failure copy remains channel-accurate (call/email/text) |
| Form failure copy | local + deployed bundle inspection | fixed and deployed (`edac89e`): honors the server's `503 not_configured` signal, attempts the static fallback, and shows channel-accurate alternatives (call/email; never "text" while SMS is unverified) |
| Estimator on production | live wizard flow | range appears for in-area ZIPs; out-of-area routes to manual confirmation (verified locally before deploy; live behavior matches) |

Lighthouse/PageSpeed Insights could not be run: the public PSI API returned a daily-quota `429`.
The Core Web Vitals above are direct Chromium measurements with the method recorded, not
Lighthouse scores.

## Verified G�� production hotfix (2026-10-01, commit `6afe7a1`)

| Check | Method | Result |
| --- | --- | --- |
| Estimator final-step navigation | Committed browser suite, 360/768/1440 px | steps 1G��5 show Continue (+Back from step 2); step 6 shows Back + **exactly one primary action** labelled "Send My Request"; no Continue. Root cause fixed at the stylesheet (`[hidden]{display:none!important}` G�� `.btn`/`.field` display rules were overriding the `hidden` attribute) |
| Wizard regression suite | `npm run test:browser` | navigation contract at three widths, validation blocks advancement, **fresh start after reload** (no draft is stored), double-submission prevention (button disabled while sending; honest failure; re-enabled), no 360 px overflow |
| Other `hidden` elements | Browser suite | live estimate panel hidden initially; STR-only field hidden for standard service; honeypot unaffected |
| Unit tests | `npm test` | 52/52 pass |
| Deployment | Cloudflare Pages check-run for `6afe7a1` | success; fresh bundle hashes served; site serves the new build |
| Public (build-time) Web3Forms key | masked bundle inspection | present in the deployed bundle (value not logged) |
| Runtime Web3Forms relay | live `/api/lead` marked probe | `200 {"ok":true}` G�� provider accepted |
| Four live funnels (owner-authorized, clearly marked tests) | real browser submissions | residential, instant estimate, commercial, STR: each `/api/lead` G�� `200`; correct success message; redirect to `/thank-you/`; estimate final step showed range `$235 G�� $285` and one primary action |
| Inbox delivery | owner inbox | **pending owner confirmation** G�� API acceptance is not inbox delivery |

## Verified G�� lead-submission autofill defect (2026-10-02, commit `fix/lead-submission`)

Owner report: the six-step estimator answered GǣYour request could not be verified. Please try
againGǪGǥ and stayed on the form.

| Check | Method | Result |
| --- | --- | --- |
| Root cause reproduction | Real-browser run against production with the honeypot populated | Exact owner message reproduced with **zero `/api/lead` requests**: the client rejected locally. With the trap empty, the request was complete and valid (40 fields, contact present, no honeypot, no Turnstile token) |
| Relay health | Live `POST /api/lead` with a clearly labeled synthetic probe | `HTTP 200 {ok:true}` G�� the relay and provider delivery work; the probe also proved the server has no Turnstile secret configured (no token was required) |
| Turnstile state | Production HTML inspection | No Turnstile widget/site key in the build, so the failure could not be a Turnstile rejection |
| Root cause resolution | Hidden trap renamed from the autofill-magnet `company_website`/GǣCompany websiteGǥ to an unintelligible `extra_ref` with password-manager ignore attributes and no label; the old field is no longer a trap so a cached bundle or autofill can never cost a customer their submission | Verified in the built DOM and unit tests |
| Error classification | New distinct reasons: `verification_failed` (security-check copy + widget reset), `spam_rejected`, `invalid_request` (fix-the-form copy); unknown 400/422 no longer masquerades as spam | Browser regression tests |
| Answers preserved | Every failure path leaves all entered values on the page and re-enables retry | Browser regression tests |
| Full suites | `npm run check`, `npm test` (241), `npm run test:browser` (62), `npm run validate`, `audit:facts` | Pass |

One clearly labeled synthetic probe was delivered during diagnosis
(`[TEST - ENGINEERING] Turnstile configuration probe - do not schedule`); inbox receipt awaits
owner confirmation.

## Verified G�� branding, marketing and lead-notification release (2026-10-02)

| Check | Method | Result |
| --- | --- | --- |
| Premium header lockup | Real Chromium at 320/390/768/1024/1280/1440 px; screenshots inspected | Circular mark with script GǣSparklingGǥ + spaced GǣSTANDARDGǥ; no descriptor or tagline in the mark; mobile legibility and no overflow verified; `/estimate/` intro spacing reduced |
| Header/nav contract | `npm run test:browser` | 7/7 header-about tests (fit/alignment at four widths, brand identity, mobile lockup, About page) |
| Platform registry | Unit/config + browser tests | 19 platforms prepared; only confirmed profiles render; pending platforms never appear. **Superseded (2026-10-03):** eight confirmed profiles now render G�� see the social Follow Us section below |
| UTM expansion | `npm run marketing:links` + `npm run marketing:verify` | 51 tracked inbound links (29 ready, 22 prepared G�� refreshed 2026-10-03); all committed QR assets decode-verified; docs byte-identical on check |
| GA4 mapping | Documentation | EventG��key-event mapping added; website **generation** verified. 2026-10-03 discovery: the GTM container had **zero tags**, so GA4 receipt was never possible. Import files + exact dashboard steps prepared (`docs/analytics/GTM-CONTAINER-SETUP.md`). **Superseded:** the owner later published GTM Version 3 and GA4 receipt is now owner-confirmed G�� see the GA4 section below |
| Lead notification format | `tests/lead-notification.test.ts` (11 cases) + `tests/api-verification.test.ts` | Ordered sections, exact figures, verbatim notes, mismatch ACTION REQUIRED, raw codes separated, no credentials/origin |
| Full suites | `npm run check`, `npm test` (252), `npm run test:browser` (64), `npm run validate`, `pending`, `audit:facts`, `smoke` | All pass |

One clearly labeled production format-review submission is sent after deploy; inbox receipt awaits
owner confirmation.

## Verified G�� header typography, advance reservations and gift certificates (2026-10-03)

| Check | Method | Result |
| --- | --- | --- |
| Wordmark treatment | Real Chromium at 320G��1440 px + `/brand-preview/` (before removal); screenshots inspected | Owner selected **Brand A2** (`romantic-script` + Great Vibes, already the default); crest unchanged; true Fraunces italic self-hosted; no overflow. The temporary `/brand-preview/` page was removed after the decision |
| 60-day advance window | Browser test (attributes + out-of-window rejection) and server test (+90-day date discarded with a note) | Exactly 60 days client-side; server never forwards an out-of-window date |
| Reservation tracking | Documentation + ledger CSV | Six statuses, unique references, Google Sheet setup, gift-redemption accounting |
| Gift page + request flow | Browser tests (desktop/mobile) | Request mode only; honeypot trap works; no checkout attempt; success copy states no payment was taken |
| Redemption + checkout-return pages | Browser tests | Redeem page echoes a valid code and refuses malformed refs with zero API calls; success page is noindex and never claims issuance |
| Certificate artwork + QR | `npm run gift:certificate --sample` + screenshot + jsQR self-check | Printable certificate renders correctly; QR decodes to the exact redeem URL; `gift-out/` git-ignored |
| Stripe security | Unit tests (signature valid/tampered/wrong secret/expired/multi-signature; amount allowlist; disabled/unconfigured/paid-without-notifier gates) | All pass; paid purchase with no notifier returns 500 so Stripe retries |
| Full suites | `npm run check`, `npm test` (274), `npm run test:browser` (69), `npm run validate`, `pending`, `audit:facts`, `smoke` | All pass |

## Verified G�� GA4 tracking completion package and Brand A2 finalization (2026-10-03)

| Check | Method | Result |
| --- | --- | --- |
| GTM import artifacts | `npm run analytics:gtm` / `analytics:gtm:verify` + JSON parse (13 tags/12 triggers/7 variables full setup; 12/12/7 events-only) | Generated and byte-stable; unique IDs; every event has an exact-match `{{_event}}` trigger, a GA4 event tag and only allowlisted parameters |
| Taxonomy G�� GTM mapping lock | `tests/gtm-import.test.ts` (6 cases) | Parses `src/lib/analytics/events.ts` and the generated JSON: names, parameters, Data Layer Variables and the Google tag all match; no unexpected parameter keys |
| Website event generation | `tests/browser/analytics-events.test.mjs` (4 cases) | No Google script and no event before consent; one GTM load after consent; `call_click`/`text_click` fire with allowlisted `cta_slot`; `estimate_start`/`estimate_step`/`estimate_complete` fire in the funnel; `cleaning_request_submit` + `booking_request` fire only after provider acknowledgment; a failed submission emits nothing |
| Consent protection preserved | Same browser tests + existing `gps-gtm` consent test | Zero Google requests before a choice; exactly one GTM script after accepting; failed submissions never counted |
| Brand A2 finalization | `npm run check`; header browser tests; build output | `romantic-script` + Great Vibes already the default; temporary `/brand-preview/` page and its sitemap exclusion removed; 7/7 header-about tests pass at 1024G��1680 px |
| Gift-certificate pause | Code inspection + full suites | `enabled: false`, no checkout attempt in request mode, page states no payment is taken; Stripe code dormant |
| Full suites | `npm run check` (0 errors), `npm test` (280 pass), `npm run test:browser` (73 pass), `npm run build` (21 pages), `npm run validate` (incl. new GTM artifact check) | All pass |

**Later confirmed (owner, 2026-10-03):** after importing the prepared configuration, the owner
published their reviewed GTM container (Version 3). GA4 `G-LG222LQRQ2` now receives page views,
estimator starts and all three successful inquiry submit events; the residential, commercial and
STR submission tests and the analytics consent tests passed; the three primary key events are
configured. The live account configuration is authoritative and must not be republished or
overwritten without authorization.

## Verified G�� attribution preservation and lead-notification mapping (2026-10-03)

**Root cause:** `captureAttribution()` ran on every page and unconditionally overwrote the
`latest` touch, so any internal navigation, refresh or direct view replaced a campaign with a
blank touch (and recorded the same-domain referrer as a referral). The lead notification also
mapped plain `utm_*` keys that the collector never emits (`first_utm_*`/`latest_utm_*`), so the
email lost the campaign and leaked `latest_utm_*` into "More details". Existing leads already
delivered are unchanged; the corrections apply to future attribution and notifications.

| Check | Method | Result |
| --- | --- | --- |
| Collector rules | `tests/attribution.test.ts` (8 cases) | Facebook arrival + estimator navigation keeps the campaign; multiple Nextdoor internal visits never erase it; a new campaign updates latest-touch but not first-touch; direct visits seed once and never overwrite; external referrals recorded only without a campaign (same-domain referrers ignored); ad click ids survive navigation and a later campaign; identical-campaign refresh is a no-op; long ids clipped, malformed referrers ignored |
| Notification mapping | `tests/lead-notification.test.ts` (+3 cases; 14 total) | Clear first-touch and latest-touch source/medium/campaign/content labels; landing page/referrer labeled latest-touch; click id appears exactly once; no `More details G�� *utm*` leakage; legacy plain `utm_*` fallback still maps |
| End-to-end chain | `tests/browser/attribution.test.mjs` (4 cases) | Facebook campaign page G�� real internal navigation to the estimator G�� completed request carries `first_utm_source=facebook`, `latest_utm_*`, and the campaign landing page; new campaign vs first-touch; external referral recorded; same-domain navigation never becomes a referral |
| Analytics/consent untouched | `tests/browser/analytics-events.test.mjs`, `gps-gtm.test.mjs` re-run | No change to event names, payloads or consent loading behavior; no customer data added to analytics |
| Full suites | `npm run check` (0 errors), `npm test` (291 pass), `npm run test:browser` (77 pass), `npm run build` (21 pages), `npm run validate`, `pending`, `testimonials`, `audit:facts`, `smoke` | All pass |

## Release status G�� deployed (2026-10-03)

- **Owner-authorized release deployed:** `origin/main` = **`62a1a46`** (2026-10-03; GitHub Actions
  `validate` runs green; Cloudflare Pages served each build).
- The deployed commit set: `8b8dde4` (GTM import package + Brand A2), `03d6ba8` (UTM counts),
  `53a85aa` (GTM doc cleanup), `0f3c38c` (attribution repair + first/latest labels), `5a4a024`
  (marketing documentation consolidation), `7a51efa` (release closeout documentation),
  `cdc4971` (six-profile social integration + Follow Us upgrade), `6ebc3fb` (social deployment
  closeout) and `62a1a46` (compact logo-only Follow Us redesign).
- The earlier five-commit build (`5a4a024`) removed `/brand-preview/` (now 404) and deployed the
  repaired attribution logic; `cdc4971` added the eight confirmed Follow Us profiles; `62a1a46`
  replaced the pill links with 52px circular logo-only buttons (verified live at 1280/390/320).
- **Limitations:** the GA4 account results are owner-confirmed external verification, not
  repository tests. The attribution fix cannot retroactively repair previously clobbered `latest`
  records; it applies to future attribution (existing delivered emails are unchanged). Any
  post-release local documentation follow-up is unpublished until the owner authorizes another
  push.

### Live production acceptance (2026-10-03)

| Check | Method | Result |
| --- | --- | --- |
| Pages + navigation | Live HTTPS + Playwright | Home, estimate, contact, gift certificates, about, recurring and service-area all `200`; header/footer links present; no `brand-preview` links; removed page returns `404` |
| Sitemap | Live fetch | 16 URLs, correct domain, no `brand-preview`/thank-you/leave-review/gift-utility pages |
| GA consent control | Playwright, fresh profiles | 0 Google requests before consent; 0 after refusal; after acceptance exactly **1** GTM container (`gtm.js?id=GTM-KSQ26HMG`) and **1** GA4 tag (`gtag/js?id=G-LG222LQRQ2`, injected by the container) G�� no duplicate tag, no site-installed `gtag.js` |
| Gift certificates | Live page | Request mode only (`data-gift-status="request"`), no purchase element, page text confirms no payment is taken |
| Reservation window | Live estimator | Preferred-date maximum exactly 60 days out (`2026-12-02` on 2026-10-03) |
| Attribution + notification (one labeled submission) | UTM arrival G�� internal navigation to `/contact/` G�� single submission labeled "RELEASE ACCEPTANCE TEST (please ignore)" | Campaign preserved after navigation (`first_utm_source=facebook`, `latest_utm_source=facebook`, `latest_utm_campaign=profile`, `landing_page=/`, no same-origin referrer recorded); `/api/lead` returned `ok:true`; the built notification shows `Attribution G�� First-touch source: facebook`, `Attribution G�� Latest-touch source: facebook`, `Attribution G�� Latest-touch campaign: profile`, `Attribution G�� Latest-touch landing page: /`, with no attribution leakage into "More details" |
| CI | GitHub Actions | `validate` run `37132056171` completed successfully on the pushed SHA |

One labeled acceptance inquiry was sent (no repeats). Inbox confirmation by the owner remains the
final external check.

## Verified G�� six new social profiles and the Follow Us upgrade (2026-10-03)

Owner-supplied profiles added: TikTok, Pinterest, Rumble, Gab, Parler and Locals (plus the
existing Facebook and Nextdoor) G�� **eight confirmed profiles render**. Each supplied URL returned
HTTP 200 on 2026-10-03 (destination reachable; not independent identity verification).

| Check | Method | Result |
| --- | --- | --- |
| Eight confirmed profiles | `tests/browser/social-links.test.mjs` (4 cases) | Correct labels, exact URLs, `target="_blank"`, `rel="noopener noreferrer"`, accessible new-tab text; pending platforms (GBP, Bing Places, Yelp, Instagram, YouTube, X, Threads, LinkedIn, Alignable, Reddit) never render |
| Official brand marks | Browser test + screenshot inspection | Every confirmed profile uses a real mark, never a monogram placeholder; Nextdoor is the official house-"n" favicon geometry in official brand green (`#1B8751`); Gab, Parler and Locals use their official assets (`src/components/SocialIcon.astro` records each source); no counterfeit hand-drawn logos |
| UTMs | Browser test | Outbound profile URLs never carry UTM parameters |
| Responsive layout (pill design, later superseded) | Screenshots at 1280/768/390/320 + browser tests | 4-column grid on tablet/desktop (two tidy rows), 2-column on phones, single column under 26rem; zero horizontal overflow at every width; no label truncation at 320px; G��44px touch targets. **Superseded by the logo-only redesign below** |
| Locals link registry | `npm run marketing:links` + `npm run marketing:verify` | Locals profile link generated from the registry (`?utm_source=locals&utm_medium=organic_social&utm_campaign=profile`); registry now 51 links (29 active, 22 prepared); documents regenerated and byte-identical on check; QR assets unchanged |
| Tracked-link placement reconciliation (owner-confirmed 2026-10-03) | Registry flags + `npm run marketing:verify` | The owner confirms the basic tracked UTM website/bio links are placed on the eight live profiles (Facebook, Nextdoor, TikTok, Pinterest, Rumble, Gab, Parler, Locals); their registry entries flipped to active (`pending: false`) and the generated docs regenerated. Instagram, YouTube, GBP and the other platforms remain prepared, not placed G�� account existence, placement and verification stay distinct |
| Scope safety | Git diff + full suites | No changes to GA4/GTM, consent, estimator pricing, customer forms, reservations or payment systems; `functions/` untouched |
| Full suites | `npm run check` (0 errors), `npm test` (291 pass), `npm run test:browser` (78 pass), `npm run build` (21 pages), `npm run validate`, `pending`, `smoke`, `testimonials`, `audit:facts` | All pass |

### Social integration deployment acceptance (2026-10-03, `cdc4971`)

| Check | Method | Result |
| --- | --- | --- |
| CI | GitHub Actions | `validate` run `37139504672` completed successfully on the pushed SHA |
| Deployed build | Live production fetch | The Locals profile link is live; the deployed Follow Us section contains all eight platforms |
| Eight links + destinations | Live Playwright + HTTP checks | Exact owner-supplied hrefs, `target="_blank"`, `rel="noopener noreferrer"`, accessible labels, no UTMs. Seven destinations returned HTTP 200 to the scripted check; Facebook returned HTTP 400 (typical anti-bot response G�� the owner-confirmed URL is unchanged and was already rendering) |
| Official marks | Live DOM inspection + production screenshots | Nextdoor renders the official house-"n" favicon geometry in `#1B8751`; Gab, Parler and Locals render their official assets; no monogram placeholders among the eight |
| Layout | Production screenshots at 1280/768/390/320 | 4-column desktop/tablet, 2-column phone, single column at 320px; zero horizontal overflow; no truncated labels at any width |
| Consent + unrelated functionality | Live Playwright | 0 Google requests before consent/after refusal; after acceptance exactly 1 GTM + 1 container-injected GA4 tag; home/estimate/contact/gift/about/recurring all `200`; gift certificates still request-only; reservation window still 60 days (`2026-12-02`). No form submissions were made |

## Verified G�� Follow Us logo-only redesign (2026-10-03)

The owner rejected the large white pill-shaped links. The approved direction G�� compact,
logo-only circular buttons G�� was implemented directly (no alternative layouts).

| Check | Method | Result |
| --- | --- | --- |
| Appearance | Real Chromium + screenshots | Eight official marks in single 52px warm off-white circles (1px sand border, 12px gaps), no visible labels, no nested circles, no heavy shadows; plum background, Follow Us heading and gold panel border unchanged; compact padding |
| Interaction | Screenshots + CSS | Restrained hover (gold border, 1px lift) and a clearly visible gold keyboard-focus ring (`outline: 3px solid var(--color-champagne-300)`); reduced-motion support retained |
| Accessible names | Browser test via role query | Every link exposes `<platform> G�� Sparkling Standard (opens in a new tab)`; no visible label element remains |
| Links/security | Browser test | All eight exact owner-supplied URLs, `target="_blank"`, `rel="noopener noreferrer"`, no UTM parameters, G��44px targets |
| Layout | Screenshots at 1280/768/390/320 + browser tests | Desktop: heading left + one row of eight right (section 124px tall); tablet: stacked naturally (189px); phones: two balanced rows of four (247px); 320px no horizontal overflow, no clipped icons |
| Icons preserved | Browser test | Official Nextdoor house-"n" (`#1B8751`), Gab, Parler and Locals marks unchanged; no monogram placeholders among the eight |
| Full suites | `npm run check` (0 errors), `npm test` (291 pass), `npm run test:browser` (78 pass), `npm run build` (21 pages), `npm run validate`, `pending`, `smoke`, `testimonials`, `audit:facts` | All pass |

Screenshots (kept outside the repository): `%TEMP%\opencode\social-redesign-shots\` G��
`desktop-1280-follow.png`, `tablet-768-follow.png`, `mobile-390-follow.png`,
`mobile-320-follow.png`, `desktop-focus.png`.

## Verified G�� founder portrait on the About page (2026-10-03)

The owner supplied a professional portrait (`assets/owner/Headshot.jpg`) and requested it be displayed
prominently on `/about/`. It was converted to `src/assets/images/hayli-founder.webp`
(1164 +� 1351, 42.9 KB, metadata stripped) for Astro's image pipeline and replaces the
representative cleaning photograph beside the founder narrative.

| Check | Method | Result |
| --- | --- | --- |
| Genuine owner asset | Asset conversion + browser test | `hayli-founder.webp` derived from the owner's `Headshot.jpg`; no stock or AI replacement; the browser test asserts the `hayli-founder` source and the alt text naming Hayli |
| Natural proportions | Browser test | Loaded image is 1164 +� 1351 (ratio G�� 0.861); never cropped to a stock aspect ratio; no facial cropping |
| Identification | Browser test | Visible "Hayli" + "Founder / Owner-Operator" beside the portrait (from `business.founder`, never hard-coded) |
| Responsive delivery | Astro `<Image>` | WebP output with `widths={[420, 640, 900]}` and `sizes="(min-width: 56rem) 30rem, 92vw"`; explicit dimensions prevent layout shift; lazy/async |
| Content preserved | Browser test | Founder story (`#story`, `#pace`) and heritage (`#heritage`) intact; the detail-first checklist moved to its own card (no longer sharing the founder card); estimate CTAs unchanged |
| Stock removal | Git diff + register | The unused representative `cleaning-gloves-detail.jpg` was removed and its register row deleted; the portrait is recorded as genuine owner-supplied material |
| Layout | Screenshots at 1280/768/390 + browser checks | Portrait leads the founder section on phones (order swap) and sits beside the story on desktop; no overflow or clipping |
| Full suites | `npm run check` (0 errors), `npm test` (291 pass), `npm run test:browser` (79 pass), `npm run build`, `npm run validate`, `pending`, `smoke`, `testimonials`, `audit:facts` | All pass |

## Verified G�� GBP status update + execution layer (2026-10-08)

Owner-confirmed fact: **Google Business Profile is verified and publicly visible.** At the time of
this check the exact profile URL and "Ask for reviews" link were **not present anywhere in the
repository** (`business.socials.googleProfile`, `business.reviews.profileUrl`,
`business.reviews.submissionUrl` were still `PENDING`) G�� capturing them was the remaining owner
action, and no URL was constructed. *(Superseded later the same day: the owner supplied the exact
URLs G�� see the next section.)*

| Check | Method | Result |
| --- | --- | --- |
| GBP status propagated | Repository-wide grep sweep (`*.md`, `*.ts`, `*.astro`, `*.mjs`) | No stale GBP "verification pending / in progress / not publicly visible" statements remain; the only surviving "verification in progress" references are Instagram (legitimate) and the generic status-vocabulary row |
| Tracked GBP links activated | `src/config/marketing-links.ts` pending flags | The four GBP links (`gbp_home`, `gbp_estimate`, `gbp_deep_clean`, `gbp_gift_post`) moved prepared G�� ready (registry now 38 ready / 18 prepared) |
| Generated link docs | `npm run marketing:links` + `npm run marketing:verify` | 3 documents + 57 QR files written; registry valid, documents in sync, every QR decodes to its intended URL |
| Execution layer | `docs/marketing/WEEKLY-EXECUTION-PLAYBOOK.md` created | Daily/weekly operating front door; linked from `OPERATIONS-HUB.md`, `GROWTH-SYSTEM.md` and the AGENTS.md system map |
| Internal references | Automated `docs/...` reference check across all markdown | All references resolve |
| No fabricated facts | `business.ts` unchanged in behavior (comments only); review/profile URLs were still PENDING at that point | No invented URL, review, or claim |
| Full suites | `npm run verify` (astro check 0 errors/0 warnings, build 21 pages, validate 1,264 links + SEO + registry + GTM + checklist leak), `npm test` (304 pass, 1 skip, 0 fail), `npm run test:print` (8 pass, 1 skip, 0 fail), `pending` (24 files), `smoke` (17 pages), `testimonials`, `audit:facts` | All pass; `audit:facts` context-review terms are pre-existing and unchanged |

## Verified G�� GBP profile + review URLs captured and live (2026-10-08)

The owner supplied the exact Google Business Profile URLs. They are now the canonical configured
values (never modified, shortened or reconstructed):

- **Public profile** (also `reviews.profileUrl` and `socials.googleProfile`):
  `https://www.google.com/search?kgmid=/g/11zz5t1059&hl=en-US&q=Sparkling+Standard+Cleaning+Co.`
- **Ask-for-Reviews** (`reviews.submissionUrl`): `https://g.page/r/CXAcv1Pp7OI2ECE/review`

| Check | Method | Result |
| --- | --- | --- |
| Canonical values configured | `src/config/business.ts` | The three fields hold the exact owner-supplied URLs; no PENDING remains for GBP/review links |
| `/leave-review/` page activates | Build + page inspection | The page renders the real review CTA (honest fallback removed); still `noindex` and excluded from the sitemap |
| Follow Us renders GBP | `SocialLinks.astro` (non-PENDING URL) + browser suite | Google Business Profile renders as the first profile; nine confirmed profiles total |
| Browser regression updated | `tests/browser/social-links.test.mjs` | Confirmed list now asserts nine exact URLs (incl. the GBP URL), `social-googleprofile` CTA, no UTMs; Nextdoor glyph index updated; mobile wrap asserted as 4 + 4 + 1; GBP removed from the must-not-render list |
| LocalBusiness `sameAs` | `src/lib/schema.ts` (`socialUrls()`) | The GBP profile URL is included in structured data (owner-supplied fact) |
| No fabricated URLs | Diff review | Only the two owner-supplied URLs were added; nothing invented or reconstructed |
| Stale sweep | Repository-wide grep (`*.md`, `*.ts`, `*.astro`, `*.mjs`) | No remaining claim that GBP verification, profile capture or review-link capture is pending (Instagram/YouTube remain legitimately pending) |
| Full suites | `npm run verify` (astro check 0 errors/0 warnings, build 21 pages, validate 1,263 links + SEO + registry + GTM + checklist leak), `npm test` (304 pass, 1 skip, 0 fail), `npm run test:browser` (79 pass, 0 fail), `npm run test:print` (8 pass, 1 skip, 0 fail), `marketing:verify`, `pending` (24 files), `smoke` (17 pages), `testimonials`, `audit:facts` | All pass; `audit:facts` context-review terms are pre-existing and unchanged |

## Verified G�� form/email workflow completion (2026-10-08)

What was wrong, what was built, and what was actually run.

| Check | Method | Result |
| --- | --- | --- |
| Key/env handling | Source + docs audit | **Correct as designed and kept:** `WEB3FORMS_ACCESS_KEY` is a Cloudflare runtime Secret read only by `functions/api/lead.ts`; `PUBLIC_WEB3FORMS_ACCESS_KEY` is a build-time Text variable (same key, client-safe public identifier) for the static fallback. No secret is committed; `.env.example` and DEPLOYMENT.md match the code |
| Stale form-status docs | Doc review | `docs/marketing/COMPETITIVE-COMPARISON.md` form-delivery/travel/SMS "blocker" rows and the `VERIFICATION.md` "live form delivery pending" row were stale (all resolved 2026-10-01/02) G�� reconciled to the verified state |
| Owner email | `tests/lead-notification.test.ts` (19 cases) | At-a-glance `Summary G�� GǪ` block added (request -+ customer -+ location -+ price + verdict -+ action); detail sections unchanged; order, honesty and no-credential invariants still asserted |
| Customer confirmation email | `tests/customer-confirmation.test.ts` (10 cases) | Branded email-client-safe HTML + plain-text fallback + intro text; never says booked/paid/invoice/receipt; escaping, estimate labeling, gift/commercial variants, contact block |
| Shared request summary | `tests/request-summary.test.ts` (11 cases) | Same facts as the email; internal fields never surfaced; missing address marked "to be confirmed", never invented |
| Single-use session receipt | `tests/submission-receipt.test.ts` (5 cases) | Sanitized allowlist, single-use read, length caps, storage failures never break a submission |
| Thank-you flow | Browser `journey.test.mjs` | Summary card hidden on a direct visit; renders the stored request once; hidden again after reload; page keeps the request-only wording |
| Invalid email | Browser `journey.test.mjs` | Native validation blocks submission G�� zero network requests, no success state |
| Double submission | Browser `journey.test.mjs` | Button disabled while sending; a second click sends exactly one request |
| Provider/API failure, missing config, spam, Turnstile | `tests/api.test.ts`, `tests/failure-copy.test.ts`, browser wizard suite | Unchanged and passing (provider failure never reported as success; 503 not_configured falls back; distinct honest failure copy) |
| Commercial invoice | `tests/invoice.test.ts` (9 cases) + `node scripts/commercial-invoice.mjs --sample` | Totals to the cent; tax only with label+rate; owner-completion placeholders; no invented bank details/tax IDs/terms; HTML + text + Letter PDF written to git-ignored `invoice-out/` |
| Customer confirmation tool | `node scripts/customer-confirmation.mjs --sample` | Writes HTML + text to git-ignored `confirmation-out/`; verified contact drift guard |
| Full suites | `npm run check` (0 errors/0 warnings/0 hints, 102 files), `npm run verify` (build 21 pages; validate 1,264 links + SEO + registry/QR + GTM + checklist leak), `npm test` (344 pass, 1 skip, 0 fail), `npm run test:browser` (81 pass, 0 fail), `npm run marketing:verify`, `pending` (24 files), `smoke` (17 pages), `testimonials`, `audit:facts` | All pass; no new audit context items |

## Verified G�� Resend customer-confirmation delivery (2026-10-08)

The second transactional path: after the Web3Forms owner notification is accepted, the lead
relay sends the branded customer confirmation through Resend. The lead flow is unchanged; the
customer email is additive and best-effort.

| Check | Method | Result |
| --- | --- | --- |
| Sending module | `tests/customer-email.test.ts` (10 cases) | Verified facts drift-guard against `business.ts`; fixed subject; correct recipient; HTML + text bodies; sender/reply-to overrides; skips (no email / invalid / no key) never call the provider; provider rejection and network failure return status only; HTML escaping; log line carries no PII or key |
| Lead-function integration | `tests/api.test.ts` (7 new cases, Resend mocked) | One send after owner success; correct recipient + subject `We received your Sparkling Standard request`; HTML/text generated; Resend failure after owner success still returns `200 { ok: true }`; owner failure (`502`) never triggers a confirmation; phone-only and invalid-email requests skip safely; no duplicate send per invocation; no secret/config detail in the response |
| Failure logging | Test-captured `console.error` | `customer-confirmation: failed (provider 500)` recorded server-side; assertions prove the line contains no customer address and no API key |
| Existing paths unchanged | Full api/verification suites | Owner notification, quote verification, Turnstile, honeypot and fallback behavior unchanged and passing |
| Config/docs | `.env.example`, `scripts/generate-deploy-secrets.mjs`, `DEPLOYMENT.md` -�4/-�4a, `README.md`, `PLATFORM-STATUS.md`, `OWNER-INPUT-REQUIRED.md`, `AUTOMATION-REGISTER.md`, `CUSTOMER-CONFIRMATION-EMAIL.md`, `COMMUNICATION-TEMPLATES.md`, `GIFT-CERTIFICATES.md`, `LEAD-NOTIFICATION-FORMAT.md`, `privacy.astro` | Secret is server-side only (`RESEND_API_KEY`); sender-domain verification and the one controlled live test documented; no remaining claim that a Web3Forms paid autoresponder is required |
| Full suites | `npm run check` (0 errors/0 warnings/0 hints, 103 files), `npm run verify` (build 21 pages; validate 1,264 links + SEO + registry/QR + GTM + checklist leak), `npm test` (361 pass, 1 skip, 0 fail), `npm run test:browser` (81 pass, 0 fail), `smoke` (17 pages), `pending` (24 files), `testimonials`, `audit:facts`, `marketing:verify` | All pass; no real email sent (all provider calls mocked) |

## Verified G�� production deployment + controlled live form test (2026-10-08)

Deployed `c8a9723` (form/email/invoicing workflow) and `f92719c` (address ZIP fix) via GitHub
`main` G�� Cloudflare Pages; production serves the new build (thank-you summary markup + Resend
privacy disclosure live).

**Controlled live test** G�� Playwright against production, clearly marked data (`SS Live Form
Test`, `owner@sparkling-standard.com` as the customer address, notes
`LIVE TEST G�� NOT A REAL CUSTOMER G�� VERIFY OWNER + CUSTOMER EMAIL DELIVERY`):

| Stage | Result |
| --- | --- |
| Address + ZIP | **PASS** G�� suggestion G�� pin G�� ZIP `32502` auto-filled G�� step advanced |
| Submission | **PASS** G�� exactly one `/api/lead` request: `200 {"ok":true,"verification":{"status":"verified","travel_verified":true,"travel_method":"route","config_match":"match"}}` |
| Owner notification | Accepted by Web3Forms (`200`). Inbox arrival **owner-side confirmation pending** |
| Customer confirmation | Send path exercised exactly once (no duplicate send). Inbox arrival **owner-side confirmation pending** |
| Success UI + thank-you | **PASS** G�� summary accurate (service/home/address/date/provisional range `$225G��$275`/reference `SS-20261009-OYL0G8`), hidden after reload (single-use) |
| Analytics | **PASS** G�� `estimate_start`, `estimate_complete`, `cleaning_request_submit`, `booking_request` each fired once; no duplicate conversion; attribution intact |
| Console / network | **PASS** G�� no console errors, no page errors, no failed responses |

**Defect found and fixed (`f92719c`):** exact provider suggestions with embedded coordinates skip
the resolver, so the required ZIP stayed empty and the address step could not advance (typing the
ZIP afterwards invalidated the confirmed pin). Fix: fill the ZIP from the provider label under the
same `applyingResolved` guard the resolver path uses. Regression test added
(`tests/browser/journey.test.mjs`, `exactSuggestion` mock) G�� fails without the fix, passes with it.

**Not claimed:** inbox delivery of the two emails and the Resend dashboard status G�� those require
the owner's inbox/account and remain owner-side. Production checks: home, `/contact/`,
`/estimate/`, `/thank-you/` and `/leave-review/` all return `200` with the expected markup; no
server-secret names in client chunks.

**CI note:** the `validate` workflow fails at `tests/routes/privacy.test.ts`
(`git check-ignore canvass-out`) G�� pre-existing and environment-dependent (passes locally where
`canvass-out/` exists; fails in a fresh checkout because `.gitignore` uses the directory pattern
`canvass-out/`). Identical failure on the three preceding pushes; unrelated to this work.

## Pending (cannot be verified in this environment G�� owner or tooling required)

| Item | Why pending | How to verify |
| --- | --- | --- |
| Live form delivery re-check | Delivery itself is owner-confirmed operational (2026-10-01); inbox receipt cannot be re-verified from the repo | After any form/submission change, submit one clearly marked test per category and confirm it arrives at `owner@sparkling-standard.com` |
| Live Turnstile | Requires Cloudflare keys | Enable, submit, confirm challenge appears server-side |
| Real route distance / EIA price | Requires `TRAVEL_ORIGIN` + provider keys | `POST /api/travel` after deployment with keys |
| Cloudflare preview environments | **Not used by owner decision (2026-10-02).** Production deploys from `main` only; no preview branches, Preview environment variables, preview secrets or Cloudflare Access are configured or required | No action; a temporary `PUBLIC_PREVIEW_MODE=true` staging deploy remains available if ever needed |
| Real-device mobile smoke | Playwright emulation only (no physical device) | Manual pass on a phone: estimate flow, sticky bar, tap-to-call |
| Visual review (founder eye) | Screenshots prepared for review; automated checks cannot judge taste | Owner reviews the live site and provided screenshots; change requests tracked in git |
| Lighthouse lab metrics | Needs a deployed URL and Chrome | Run PageSpeed Insights on the production site |
| Genuine photography | No real Sparkling Standard project photos exist yet; representative licensed interiors are registered in `docs/design/IMAGE-SOURCE-REGISTER.md` | Replace stock files with permissioned real photos, then verify `astro:assets` output and update the register |
| Search indexing | Post-launch | Search Console coverage after sitemap submission |
| GTM container tags | Requires the owner's GTM dashboard | Import `docs/analytics/gtm-import/gtm-ga4-full-setup.json` (or events-only), verify in Preview, publish |
| GA4 event receipt + key events | Requires the owner's GA4 dashboard | DebugView/Realtime while running the documented test journey; mark the three primary key events; turn off Enhanced Measurement form interactions |

## How to re-run everything

```bash
npm install
npm run verify           # check + build + validate
npm test
npm run analytics:gtm:verify
npm run smoke
npm run testimonials
npm run audit:facts
npm run pending                            # passes on the branded build
node scripts/validate-production-env.mjs   # still expected to fail until owner launch inputs land
```

Browser checks (requires Playwright with Chromium available; run `npm run preview` first):
page loads, viewport overflow, console errors, sticky bar, axe-core WCAG scan, and the estimator
wizard flow were verified with a temporary Playwright harness during the October 2026 recovery
session. Screenshots at 360/768/1440 were produced for owner review.