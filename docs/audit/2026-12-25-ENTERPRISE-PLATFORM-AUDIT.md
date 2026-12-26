# Enterprise Platform Audit - 2026-12-25

**Audit subject:** Sparkling Standard digital operating platform  
**Repository:** `Sparkling-Standard-Cleaning-Co/Sparkling-Standard-Cleaning`  
**Audited code:** `production-safe` / `main` at `5156a973c7f4b75ff3f46df52d5dd5c09f183c76`  
**Live production deployment:** `2f2e495b-d34f-4985-b63b-6e97911e0de6` (source `5156a97`, branch `main`)  
**Live domain:** `https://sparkling-standard.com`  
**Audit posture:** Read-only audit. No production mutation, customer email, charge, refund, calendar write, booking, signature, deployment, commit or push was performed for this audit. This report itself is a new, uncommitted documentation file.

---

## 1. Executive Summary

### Verdict

Sparkling Standard is a genuinely operational, unusually broad small-business platform, not a prototype or a template site. The production site, estimator suite, booking/hold path, CRM, invoices, documents and e-signature, administrative controls, encrypted backup pipeline and automated test suite are real and materially implemented. The current site is defensible for controlled, single-crew operation under owner attention.

It is **not yet ready for unconstrained growth or autonomous operation**. The audit found **no P0 (active existential) failure** in the audited snapshot, but it did find **six P1 issues** that should be closed before expanding payment automation, hiring a team, or relying on the platform without owner intervention.

**Overall maturity judgment: 3.4 / 5** - operational and commercially usable, with significant privacy, legal-document, scheduling-reliability and verification debt.

### Top priorities

1. **Stop collecting and broadly exposing access codes (F-01).** The public facility form and signing packet invite gate/alarm/access instructions, and the data is stored in plaintext JSON/columns; manager and finance roles have `customer.read` and the customer detail API only redacts `internal_notes`, not `access_notes` or `parking_notes`.
2. **Replace generic signed payment authorizations (F-02).** Eight signed requests across four customers contain the same generic `Recurring Payment Authorization` text. It does not identify the customer, plan, amount, frequency, maximum, expiry or collection timing, and there are zero structured payment authorizations or automatic-payment preferences in production.
3. **Harden recurring-plan synchronization (F-03).** The scheduled recurring worker failed 22 consecutive runs (19-25 December 2026) and left an active plan without occurrences until a manual action at 19:59 UTC on 25 December. That manual action created eight future occurrences, but the latest scheduled worker run still failed and the alert remains acknowledged/unresolved.
4. **Prove payment automation before first use (F-04).** All four Stripe admin gates are `true`, yet production has zero saved cards, consents, enrollments, authorizations and automatic-payment preferences. No end-to-end saved-card, off-session charge, automatic collection, refund or dunning acceptance was performed during this audit.
5. **Operationalize consent and retention (F-05).** `customer_consents`, `retention_policies` and `legal_holds` are all empty; the codebase contains no consent-insert path. Forty-six expired admin sessions and thirty expired holds remain stored, and access/payment consent is embedded in documents rather than a searchable, revocable registry.
6. **Patch the build toolchain (F-06).** `npm audit` reports 17 vulnerabilities including 2 critical and 10 high; the direct `astro` dependency is critical and only fixed by a major upgrade to Astro 7.5.3.

### Direct answers

| Question | Answer |
| --- | --- |
| Is the site live and technically working? | Yes. Production is served from the current `main` build; protected endpoints return 401, the public site and core readiness endpoints respond, and latest CI records show the unit, browser and static validation suites green. |
| Can the business take money today? | Yes for existing Stripe-hosted invoice/estimate checkout flows, with four successful recorded payments. Not yet proven for saved-card/off-session/autopay; do not advertise those capabilities until F-04 is accepted. |
| Are signature and payment consents safe to rely on? | Not fully. Existing recurring payment authorizations are generic and one is tied to superseded terms; use only the new customer-specific review/link workflow and fresh signed terms. |
| Is customer data adequately protected? | Baseline controls are strong (MFA, CSRF, hashed tokens, private R2, security headers, encrypted backups), but access-code handling, role-level redaction, consent registry, retention and repository change control are not yet mature. |
| Can the owner run the platform without a developer? | Mostly for daily operations, but not fully. Environment-backed branch/calendar settings, recurring-worker recovery, dependency upgrades and production release governance still require technical support. |
| What should be done first? | Fix access-data handling (F-01), recurring-worker recovery (F-03), payment authorization/automation acceptance (F-02/F-04), then consent/retention (F-05) and the Astro/Vite upgrade (F-06). |

---

## 2. Scope, Method and Evidence Limits

### Method

- Inspected repository state (`git status`, `git rev-parse`, branch refs), the deployed source and the Cloudflare Pages production deployment list.
- Read the relevant implementation, migrations, role configuration, documentation and verification records.
- Ran read-only production D1 aggregate queries and foreign-key/integrity checks; no customer names, addresses, contact details, access codes, secret values or raw private notes are reproduced in this report.
- Performed unauthenticated HTTP checks against the live site, including security headers, selected protected APIs and the legacy admin surfaces.
- Reviewed production environment variable names and secret names without reading or printing values.
- Inventoried API routes, database tables, workers, workflows, tests and configuration.
- Ran `npm audit --json` locally to inspect dependency advisories. The full unit/browser/verify suites were not rerun during this audit; test evidence below comes from the latest recorded local and CI runs associated with `5156a97`.

### Evidence limits

- No owner/admin login session was available, so owner-authenticated UI click-through of every admin screen was not performed.
- No live Stripe dashboard/ledger inspection, live charge, refund, payout, letter, email delivery confirmation or customer contact was performed.
- No full legal, accounting, tax, insurance, accessibility-certification or penetration test was performed.
- No cross-browser visual pass (Firefox/WebKit/physical devices) was performed; the CI browser job installs Chromium only.
- External provider account states (Stripe balance, Resend deliverability, Google Business Profile, Search Console, Bing Places, domain DNS/billing) were not re-authenticated in this audit; where mentioned they rely on prior recorded verification and are labelled accordingly.
- Production counts are a point-in-time snapshot taken on 2026-12-25 and will change with normal business activity.

---

## 3. Verified Production Baseline

| Area | Observed evidence |
| --- | --- |
| Repository state | Branch `production-safe`; local and remote `production-safe` and `main` all at `5156a97`; working tree clean before this report was created. |
| Production deployment | Cloudflare Pages deployment `2f2e495b-d34f-4985-b63b-6e97911e0de6`, branch `main`, source `5156a97`, production environment. |
| Database | Production D1: 81 migrations, 141 application/internal tables (excluding SQLite and Cloudflare internal tables), 0 foreign-key violations, 0 orphan document signatures, 0 orphan appointments. |
| Build/tests (recorded) | Latest recorded CI `51847133015` for `5156a97`: `validate` and `browser` success. Recorded unit suite 1,351 tests (1,350 pass, 1 pre-existing skip); 69 browser test files; 3 print test files; 1 route test suite; 45 built pages; 2,717 validated links. |
| API surface | 79 TypeScript API modules: 30 root/public/shared, 35 admin, 6 employee, 3 portal, 3 internal, 1 demo, 1 preview-E2E. Not every module exposes every method; several are helpers. |
| Data snapshot | 20 customers, 37 contacts, 22 properties (19 active), 59 leads, 53 estimates, 54 booking requests, 52 holds, 36 appointments, 5 recurring plans (3 active, 2 cancelled), 35 occurrences, 5 invoices (4 paid, 1 void), 4 payments, 16 signing requests (10 signed), 104 document signatures, 58 templates (27 approved), 1 review request, 6 career applications, 183 notification events, 648 audit rows. |
| People and access | 1 active admin user, MFA enabled, 8 recovery-code records; 47 admin sessions (1 live, 46 expired); 0 manager/finance/employee admin accounts; 1 team member (active/bookable). |
| Security headers (live) | HSTS `max-age=31536000; includeSubDomains; preload`; CSP present with `default-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`, `base-uri 'self'`, `form-action 'self'`, `upgrade-insecure-requests`; `X-Frame-Options: DENY`; `nosniff`; `Referrer-Policy: strict-origin-when-cross-origin`; Permissions-Policy restricts camera, microphone and payment. CSP still permits `'unsafe-inline'` in script/style (F-15). |
| Protected endpoints (live) | Unauthenticated GET to `/api/admin/customers`, `/api/admin/accounts`, `/api/admin/backup`, `/api/admin/documents`, `/api/admin/finance`, `/api/admin/dispatch`, `/api/employee/me` and `/api/portal/data` returned 401. Internal probe endpoints are POST-only and returned 404 on GET; preview E2E session endpoint returned 404 on GET. |
| Secrets (names only) | 27 production secret entries, including Stripe, Resend, Google Maps/Calendar, Web3Forms, MapMap, backup, photo owner, portal-adjacent and ops tokens; 7 plain configuration values include the four Stripe admin flags, recurring worker flag, commercial checkout flag and routes provider. Legacy `ADMIN_SETUP_CODE`, `GIFT_ADMIN_SETUP_CODE` and `STRIPE_TEST_SECRET` remain present (F-08). |
| Payment gates | All four Stripe admin gates are `true`: saved cards, off-session, automatic collection and billing. This is activation, not proof of an exercised customer workflow. |
| Background/workers | Six worker projects: backup-monitor/scheduler, document-reminders, photo-cleanup, recurring-replenish, review-requests. Workflows include validate, booking-health, photo-cleanup, backup/backup-verify/backup-audit and database migration. |
| Backup schedule | Enabled daily at 08:30 UTC, complete scope, retention 30 daily / 12 weekly / 12 monthly. Latest recorded backup 2026-12-25T08:32:12Z (291 files, uploaded, independently verified per run summary). |

---

## 4. Business Model, Offer and Commercial Readiness

### Strengths

- Clear local-service offer: residential recurring and deep cleaning, move-in/move-out, STR turnover, commercial, church and Community Support pathways.
- Four estimator engines and a separate selection hub support different buyer types without forcing all customers through one questionnaire.
- Owner-editable pricing, promotion, travel, tax and labor configuration with `config:validate` in the prebuild path reduces the chance of silently publishing malformed pricing.
- Service pages, location content, review carousel, UTM/QR registry, local social profiles and structured data give the business a coherent acquisition foundation.
- The platform supports the entire commercial chain in code: lead, estimate, hold, booking, signing, invoices, receipts, recurring plans, customer file and communications.

### Commercial gaps and risks

- **Core delivery remains single-person.** Production has one active team member and three active recurring plans; planning capacity is not a substitute for available labor. This is the largest commercial continuity risk (F-13).
- **Recurring synchronization reliability is not yet automatic.** The recent worker failure required manual repair and left an unresolved alert (F-03).
- **Payment automation has been enabled but not proven.** Saved-card/off-session/automatic collection paths are not exercised by any customer record (F-04), and existing signed payment authorizations are generic (F-02).
- **Several growth capabilities are deliberately dormant:** Tampa is inactive/setup; review automation has one historical review request and is disabled; the customer portal has zero usage; commercial proposals/contracts, payroll time events and portal requests are unused in production.
- **No direct inbound-email automation** was observed for the hiring mailbox; direct email to the hiring address is an owner workflow, not an automated integration. This matches prior documented operational limits.
- **Cost posture:** the platform is built on free/low-cost Cloudflare, GitHub, Astro, Resend, Stripe, MapMap and Google services. No new billable service was added by this audit. The owner should still verify usage-based bills directly in provider consoles; those figures are not available in the repository.

---

## 5. Public Website, Brand, Content and SEO

### Findings

- The static Astro site is thin-page, component-driven and fast by construction; it avoids a CMS/database on the public presentation path.
- Built output is 45 pages with validation reporting 2,717 links; recorded smoke/validation checks pass for the current source.
- Seven service query clusters have one owning page each, avoiding thin duplicate city pages.
- The owner-approved circular logo, favicon/PWA/social assets, canonical domain, sitemap and robots configuration are present in the repository and build pipeline.
- Twelve active social profiles are represented in code/configuration; outbound links use safe attributes and accessible names per existing browser tests.
- No live visual browser review was performed in this audit, so pixel quality, content freshness and final call-to-action polish remain owner/design responsibilities rather than certified facts.
- The review carousel uses the owner-approved genuine review set; no fabricated review content was found in the record inspected.

**Assessment:** public acquisition surface is a strength. Keep content changes in the single-source configuration files and continue compiling the real-project proof library rather than adding unsupported claims.

---

## 6. Analytics, Tagging and Consent Operations

- `src/scripts/consent-controller.ts` and `src/lib/analytics/events.ts` implement a consent-gated model: GTM/GA4 and Umami load only after explicit analytics consent, Consent Mode defaults are denied, and event payloads are allowlisted.
- Attribution is captured for lead records only; internal navigation and same-domain referrers are excluded from referral capture.
- GA4 container installation and key events were previously owner-reported/operational; this audit did not open GA4, GTM, Search Console or DebugView, so current event receipt is not re-certified here.
- **Related governance gap:** analytics consent in the browser is not the same as a durable customer-consent registry. Photo/marketing consent captured during paperwork has no operational registry rows (F-05).
- UTM/QR generation and validation scripts exist; no unsupported tracking claims should be added to public pages while analytics consent is denied.

---

## 7. Customer Experience and Accessibility

### Strengths

- The browser suite contains 69 test files and covers the estimator, mobile viewports, accessibility naming, keyboard/dialog behavior, the booking calendar, checkout copy, social links, admin forms and document flows.
- Recorded checks include no-positive-tabindex/accessibility names, focus handling, responsive phone-width checks and policy-modal behavior.
- The estimator uses progressive disclosure, visible step state and explicit mobile prompt/scroll behavior; the customer journey is backed by focused tests.

### Gaps

- CI installs and runs **Chromium only**; there is no recorded Firefox/WebKit browser job or physical-device session in the current CI definition.
- There is no automated axe-core/WCAG 2.2 audit or performance budget in the repository; existing accessibility tests are targeted rather than full-standard certification.
- A legacy `/gift-admin/` page remains publicly served and renders a password form that can never succeed because its API is retired (F-09). This is a poor dead-end experience and should be removed or redirected.
- The customer portal has zero production usage, so portal UX and email-link recovery have not been validated with a real customer journey (F-10).
- The facility request form asks for sensitive access instructions in a public intake field, which is both a privacy problem and a poor customer-safety instruction (F-01).

---

## 8. Estimator, Pricing, Tax and Configuration Integrity

- The four engine model (residential, STR, commercial, church) is implemented in `src/lib/estimate/` with shared calculation, quote verification, promotion, tax and seniority/facility helpers.
- Server verification recomputes quotes rather than trusting client prices; the repository records a large unit suite covering estimator arithmetic, address/rank, promotions, config validation and route functions.
- Owner-editable values are centralized in `src/config/estimators/pricing-values.ts`; `scripts/check-source-integrity.mjs` and `scripts/validate-estimator-config.mjs` run before build and CI.
- Promotions, Community Support discounts, gift certificates and facility pricing have explicit separation and fail-closed/gating behavior in code and tests.
- Taxing rules and rounding behavior are deliberately encoded, with no unsupported tax-amount claims on pages.
- **Residual risk:** the pricing rule surface is broad and coupled to many workflows; every pricing/promotion change should retain the existing release discipline (config validation, focused tests, full build/validate/browser suite, documented owner approval).

No pricing arithmetic defect was independently reproduced in this read-only audit; confidence rests on the existing extensive suite and release evidence.

---

## 9. Lead Capture, CRM and Customer Record Management

### Observed state

- 59 leads, 20 customers, 37 contacts and 22 properties (19 active) in production; 53 estimates and 54 booking requests.
- Identity/contact integrity protections are implemented: unique-contact conservative matching, shared-contact separation, primary-contact claims and booking restrictions are represented by migrations, services and tests.
- Lead capture is server-verified and rate-limited; lead readiness reports owner email, database, customer email and photo storage ready.
- Production `turnstile` readiness is **false**: no Turnstile secret is configured. Rate limits and a honeypot exist, but public lead endpoints have no interactive bot challenge (F-12).
- Access-instruction intake is a confirmed data-protection issue: the facility estimator form collects `access_notes` (placeholder explicitly references alarm/keys), the lead notification forwards it to owner email, and 10 of 16 signing requests contain access instructions in `customer_fields_json`; 2 of 22 properties have stored access/parking/internal notes (F-01).
- The customer CRM field `internal_notes` is redacted for actors without note permission, but `access_notes` and `parking_notes` are not. The manager and finance roles include `customer.read`; current production has no such users, but future delegation would inherit access (F-01).

### Data quality

- 0 foreign-key violations and 0 orphan appointment/document-signature rows in the current database.
- 30 expired `booking_holds` rows remain stored (all `held` rows had expired by 2026-12-01) alongside 46 expired admin sessions; this is a retention/cleanup observation rather than an active availability leak.
- 50 of 59 leads were marked test at some point in the audit history snapshot; test/archived separation exists in admin and should continue to be enforced in reporting.

---

## 10. Booking, Calendar and Recurring Scheduling

### Positive controls

- Public availability and booking use server-side quote verification, holds and branch-aware calendar logic; unauthenticated probes and readiness endpoints are separate from customer records.
- Production booking health previously reported connected calendar (`Sparkling Standard - Pensacola Bookings`), America/Chicago timezone, auto-confirm enabled, `realBookableResources: 1`, `minimumPlanningCrews: 2`, `planningCrews: 2`, 20-minute holds.
- Latest recorded authenticated probe was healthy on 2026-12-25; the previously open booking-availability alert resolved at 2026-12-25T13:37Z.
- 36 appointments exist: 22 confirmed, 1 completed, 13 cancelled; 17 were upcoming relative to the audit date.
- Three active recurring plans and two cancelled plans; 35 occurrence rows in total.

### Critical operational finding (F-03)

The scheduled recurring worker has a material reliability defect:

- `recurring_worker_runs`: **27 completed, 22 failed**. Failures ran consecutively from 2026-12-19 through 2026-12-25 09:00 UTC.
- Latest run (`2026-12-25`): scanned 2 plans, synced 1, errors 1. Active plan `rec_1d809bc1-03b7-43c8-88ad-1a3e352e5091` returned `conflict: 2026-12-18: past_start_unscheduled` and `error: property_coordinates_missing` in the worker detail, even though its property coordinates and precision are present in the database.
- Code path: a past-start conflict clears all eligible future dates and can append a coordinate error (`src/lib/admin/recurring-schedule.ts`, around lines 1048-1063). The plan cannot self-heal; an owner must change the schedule or manually resync.
- At 2026-12-25T19:59 UTC, after the latest scheduled failed run, eight occurrences for the plan were created (2027-01-01 through 2027-02-19) with calendar events; the plan now shows `fully_scheduled`. That is a manual remediation, not proof the worker recovered.
- The `recurring_worker` operational alert was acknowledged on 2026-12-05 and remains unresolved. A second `new_inquiries` alert is acknowledged (refreshed 2026-12-25) and unresolved.
- The plan is now scheduled, so no current zero-occurrence outage was detected at the end of the snapshot; the underlying worker failure mode and alert-closure gap remain.

### Capacity

- One active team member (`team_hayli`) is the only real bookable resource. Planning crews keep availability open but do not create staff. Any illness/vacation removes real capacity; this should be tracked as an operational P1-level business risk (F-13).

---

## 11. Documents, E-Signatures and Legal Workflows

### Strengths

- Production has 58 document templates (27 approved), 16 signing requests (10 signed), 104 signature rows; all signed-packet signature rows are signed, with 0 orphan signatures.
- Owner-facing document lifecycle, packet/revision handling, executed-copy storage, signing retrieval and reconciliation were materially strengthened in the latest release. Customer-file document buttons and signed-document/executed-PDF preview/download paths were repaired.
- The signing framework supports per-document signature capture, immutable snapshots and audit trails; a signed packet's executed SHA-256 is recorded.

### Material finding (F-02)

- **8 of 10 signed requests across 4 customers** include the `Recurring Payment Authorization`; all were generated from an identical generic template (2,960 characters; document SHA-256 `63a3bc7b18ab4d831678ef53fc94dceeb03e9a998905cf497a7c4d0a12f1fd6f`, 0 template variables).
- The generic text does not identify the customer/property/service, frequency, per-charge limit, authorization expiry or first eligible charge date. The executed packet for the reported customer retains historical biweekly `$200` terms while the active plan is now weekly `$180` beginning 2027-01-01.
- All 10 signed requests also include `Saved Payment Method Authorization (After-Service Charges)`, which explicitly states it is one-time and does not authorize recurring charges.
- The new customer-specific review/link workflow can identify and refuse generic or mismatched authorizations and preserve the original signed records; however, no corrected customer-specific authorization has been signed by those customers yet.
- Active production terms: 0 structured `payment_authorizations`, 0 `saved_payment_methods`, 0 `payment_method_consents`, 0 `payment_method_enrollments`, 0 `customer_payment_preferences`. No automatic charge should be treated as authorized from the generic records.

### Other document coverage observation

- 10/16 signing requests contain `access_instructions` (gate/parking/alarm context) in their customer fields; this is both an e-signature retention issue and part of F-01.

---

## 12. Payments, Billing, Invoicing and Financial Controls

### Ledger snapshot

- 5 invoices: 4 paid totaling `$732.00`, 1 void `$5.00` (with `$5.00` balance on the void row); 5 distinct invoice numbers, no negative totals.
- 4 succeeded payments totaling `$782.00`; difference from invoice totals is consistent with recorded tips (3 tip allocation rows). 0 refunds, 0 disputes, 0 payment reconciliation issues, 0 gift certificates/transactions in D1.
- All four Stripe admin gates are `true`; the production environment also contains Stripe live/test secret names (values not read).
- Owner reconciliation and saved-authorization review workflows exist, including read-only Stripe customer/card inspection and guarded import; the failed-payment recovery path was previously repaired and verified at the code/readiness level.

### Findings and cautions

- **No live/test-mode payment acceptance was performed in this audit.** The last verified production evidence confirms payment readiness, successful historical invoice payments and provider-side error handling, but not saved-card enrollment or recurring collection (F-04).
- **Activation is ahead of operational proof.** Enabling saved-card/off-session/automatic collection flags before any saved method, consent, enrollment or preference exists means the first real use will also be the first production exercise.
- Existing generic payment authorizations must not be treated as recurring-card consent (F-02). Any future off-session charge must reference a customer/plan-specific executed authorization and an explicit structured enrollment.
- The void invoice retaining a `$5.00` balance should be reviewed for reporting clarity: it is not a payment reconciliation error, but dashboards must continue excluding void balances from receivables.
- Financial records contain no inconsistent FK/orphan results; continued periodic reconciliation and receipt/refund acceptance are still required as volume grows.

---

## 13. Customer Portal and Account Experience

### Design strengths

- Separate passwordless portal identity using `__Host-ss_portal`, hashed single-use 15-minute tokens, 7-day sessions, CSRF, generic access responses (no account enumeration), and customer-scoped reads.
- 0 portal tokens, sessions, requests or audit rows exist in production; no active customer data is exposed through the portal today.

### Gaps (F-10)

- `PORTAL_BILLING_ENABLED` is not present in the listed production secrets, so the billing-portal action is not configured for production use.
- Portal data is a read-only snapshot plus service requests; customers cannot edit contact/profile data, choose/reschedule appointments directly, manage saved cards, enroll/cancel autopay or view account security sessions.
- Executed-document download in `functions/api/portal/document.ts` serves the stored executed text as an `executed-<id>.txt` attachment, while the signing route/portal snapshot expects PDF-style documents; this is an inconsistent customer experience and should be corrected to provide the executed PDF when present.
- No production customer has exercised magic-link login, so deliverability and end-to-end session UX remain unverified with a real user.

---

## 14. Admin, Employee and Role-Based Operations

### Controls and structure

- One active super-admin/owner account; MFA is enabled and 8 recovery-code rows exist; 3 password-reset records; 1 live session and 46 expired sessions. Admin cookie uses `HttpOnly; SameSite=Strict; Secure` on HTTPS in production; CSRF and step-up (10 minutes) protect sensitive operations.
- Four roles exist: owner (12 permissions), manager (9), finance (5), cleaner (0 explicit admin permissions). Owner-only access is preserved for high-risk actions in many routes.
- `requireActor` blocks cleaner accounts from `/api/admin/*`; branch-scoped access and audit events are implemented.
- Employee portal code supports timekeeping, jobs, checklists, documents and requests, but production has no active employee portal records and no employee login accounts; these flows remain test-covered rather than production-exercised.

### Findings and risks

- **Legacy dead page:** `/gift-admin/` is still served (200, noindex) with a legacy password/setup UI. `/api/gift-auth` now returns `410` ("gift_admin_retired_use_admin_signin"), and `/api/gift-admin` requires the canonical admin actor. The page cannot authenticate and should be removed/redirected (F-09).
- **Role-level privacy:** manager and finance roles can read customer records; `getCustomer` returns access/parking notes without redaction (only `internal_notes` is redacted). Role separation alone does not protect sensitive access data (F-01).
- **Single-owner continuity:** no second admin, no backup manager, one team member, dispatch paused (`analysis_only`, no auto-assign). Absence of the owner creates an immediate operational and administrative bottleneck (F-13).
- **Maintainability:** `src/scripts/admin.ts` is 13,969 lines, `src/lib/documents/service.ts` 3,535 lines and `recurring-schedule.ts` 1,920 lines; the admin client is the largest change-risk surface (F-17). Avoid a rewrite; extract bounded modules when touching workflows and keep browser tests authoritative.
- **Session hygiene:** expired session rows remain until next access/cleanup; 46 expired rows retained is a low-risk cleanup gap (F-05).

---

## 15. Infrastructure, Dependencies and Cost/Budget

### Platform architecture

- Cloudflare Pages static deployment with Pages Functions for public APIs, admin, employee, portal and internal token routes.
- Cloudflare D1 (`sparkling-standard-operations`) is the transactional store; Cloudflare R2 buckets hold private documents and lead photos; no KV namespace is bound in production.
- Cloudflare Workers handle scheduled backup monitoring/scheduling, document reminders, photo cleanup, recurring replenish and review requests; GitHub Actions runs validation, browser tests, backups and periodic health probes.
- Resend, Stripe, Google Maps/Calendar, Web3Forms, MapMap and GA4/GTM are integrated by server-side configuration; no database or application server is hosted outside Cloudflare.
- Production uses 27 secret entries and 7 plain configuration entries. No secret values were read during this audit.

### Dependency risk (F-06)

`npm audit` reported **17 vulnerabilities: 2 critical, 10 high, 4 moderate, 1 low**.

- Direct dependency `astro` (`^5.13.0`) is flagged critical with multiple advisories (XSS/attribute handling, server-island encrypted parameter replay, `define:vars` sanitization and related issues); the offered fix is a **semver-major upgrade to Astro 7.5.3**.
- Transitive `vite` is critical; `sharp`, `undici`, `css-select`, `domutils`, `zod` and `parse5` carry high/moderate advisories.
- Because the production site is static output, many Astro/Vite server-runtime issues are not directly reachable at the public edge. However, build/CI and developer environments process untrusted repository and asset input, and a compromised build can poison deployment output. Treat this as a P1 toolchain/security debt item, not as a currently exploited site breach.

### Cost and vendor controls

- The architecture deliberately avoids paid application hosting and paid CMS/database services. Use free-tier Cloudflare/GitHub controls where possible.
- No dependency upgrades or billable services were changed in this audit.
- Monitor usage-based costs directly (Stripe fees, Resend volume, MapMap/Google Maps requests, Cloudflare R2/D1/Workers operations); these provider-side billing figures are not evidenced in the repository.

### Dead legacy configuration and secret hygiene (F-08)

- Production secret names include `ADMIN_SETUP_CODE`, `GIFT_ADMIN_SETUP_CODE` and `STRIPE_TEST_SECRET`, even though owner setup is complete and the legacy gift auth route returns 410. Setup codes are inert while setup is disabled, but stale credentials expand the blast radius; remove/rotate after confirming no workflow depends on them.

---

## 16. Security, Access Control and Data Protection

### Verified positive controls

- MFA-enabled owner account; TOTP/email challenges, recovery codes, password reset/invite flows and step-up enforcement for sensitive admin routes.
- Admin and portal sessions store hashes, not plaintext tokens; portal uses `__Host-` cookie, Secure/HttpOnly/SameSite and CSRF; admin cookies are HttpOnly, SameSite=Strict and Secure on HTTPS.
- Public endpoints have rate limiting; lead submission includes honeypot and server verification; E2E session endpoint is unavailable in production (404).
- Tokens, secret values and customer PII were not exposed by the live security checks; private document/photo access is scoped and authenticated.
- Live headers include HSTS preload, frame denial, nosniff, referrer policy, permissions policy, and a restrictive CSP with Stripe/Turnstile/Google Maps allowances.
- Database integrity checks found 0 FK violations and 0 orphan signatures/appointments.
- D1/R2 encrypted-at-rest platform protection and AES-256-GCM encrypted backups are part of the architecture; no secret recovery material is present in the repository.

### Material findings

| Finding | Summary |
| --- | --- |
| F-01 (P1) | Sensitive access instructions collected in public/admin/signing forms and stored in plaintext JSON/columns without field-level encryption; role redaction is incomplete and policy documentation contradicts behavior. |
| F-02 (P1) | Generic recurring payment authorizations signed across four customers, not tied to actual plan terms; no structured authorization/consent state exists. |
| F-06 (P1) | Critical/high advisory exposure in the build dependency chain. |
| F-07 (P2) | Public repository and unprotected `main` branch permit unreviewed production changes if a write credential is compromised. |
| F-08 (P2) | Configuration split between D1 branch rows and environment secrets plus stale setup/test secrets. |
| F-12 (P2) | Turnstile not configured; bot protection is rate-limit/honeypot only. |
| F-15 (P2) | CSP allows inline scripts and styles; admin cookie lacks `__Host-` prefix; `sameOrigin` accepts missing Origin on auth APIs (CSRF token still required for state-changing admin actions). |

### Explicit non-findings

- No unauthenticated access to the tested admin/portal/employee APIs was found (all returned 401).
- No exposed live secret value was found in the inspected repository, response headers, public HTML or docs. This was not a full git-history secret scan or penetration test.
- No evidence of an active account takeover, unauthorized payment, or missing production encryption-at-rest layer was found; the access-data issue is inadequate application-level minimization/redaction/encryption and contradictory policy, not proof of a breach.

---

## 17. Privacy, Consent, Retention and Records Governance

### Current state

- `customer_consents`: **0 rows** and no insert code path found in `src/` or `functions/`; the customer deletion flow only removes rows.
- `retention_policies`: **0 rows**; admin storage exposes a CRUD surface but no active policies are configured.
- `legal_holds`: **0 rows**; the hold mechanism exists in storage code but is unused.
- Access/entry instructions are present in 10 of 16 signing requests and 2 properties; 1 lead payload contains access-related text. These are stored in D1 JSON/columns and can propagate to executed documents and admin/employee views.
- 46 expired admin sessions and 30 expired `booking_holds` remain stored; no automated purge is evident for those rows.
- Signed document legal acceptance/consent is captured as signature execution and document content, but there is no unified registry of marketing/photo consent, revocation timestamps, or per-customer rights workflow.

### Assessment

The platform has good security primitives but incomplete privacy operations. The practical risk is not that the site is public; it is that sensitive operational data is collected too freely, stored without dedicated protection, retained indefinitely, and cannot be reliably queried or revoked through a consent registry. F-01 and F-05 cover the remediation; owner/legal review is required for retention periods and consumer-rights procedures.

---

## 18. Reliability, Backup, Monitoring and Incident Response

### Backup and recovery

- Backup pipeline is real and active: latest daily complete backup 2026-12-25T08:32:12Z (291 files, upload=true, independently verified according to stored summary); schedule daily 08:30 UTC with 30/12/12 retention.
- Overall `backup_runs`: 75 success / 5 failure; since 2026-12-01: 48 success / 2 failure; latest failure 2026-12-04. `backup_control_jobs`: 38 success / 6 failure. 40 run summaries reference verification/restore; isolated restore workflow and encryption scripts exist (`scripts/backup/restore.mjs`, verify scripts).
- The last recorded one-off restore/backup evidence from the prior release includes encrypted archive byte counts, SHA-256 verification and OneDrive round-trip verification.
- **Residual recovery risk (F-14):** recovery key material and OneDrive authorization are stored on the owner's Windows machine (DPAPI-protected refresh token; recovery key file path was observed outside the repo). If that device/profile is lost, encrypted backups may not be recoverable without an escrowed key. Backup runs also show intermittent failures (5 in total; 2 in December), so alerting and restore drills must stay current.

### Monitoring and alerts

- Operational alerts exist in D1 and are tied to booking health, backup, recurring worker and inquiries; owner/admin emails are routed through communications settings.
- Current alert state (7 total): 1 resolved, 4 dismissed, 2 acknowledged-but-unresolved. `recurring_worker` has been acknowledged since 2026-12-05 and is still unresolved; `new_inquiries` was acknowledged on 2026-12-25 and remains open by design until handled.
- The recurring worker alert does not automatically resolve after manual plan repair; the latest scheduled worker run still failed. Alert acknowledgement currently can mask an ongoing failure without a clear expiry/escalation.
- No application performance/error SaaS (e.g., Sentry) is configured; observability relies on Cloudflare/provider logs, D1 audit/notification rows and email alerts. Incident response is owner-operated, with no evidence of an on-call/runbook test during this audit.
- Booking availability and backup failure alerting are stronger than general API error/latency monitoring; add lightweight functional/error monitoring and dashboard checks as volume grows (F-11).

---

## 19. Product Maturity, Owner Independence and Competitive Position

### Maturity scorecard (judgment, not certification)

| Dimension | Score | Basis |
| --- | --- | --- |
| Public site, brand and SEO foundation | 4.0 | 45-page static Astro build, strong page ownership, validated links, 12 social profiles, local schema and social assets; no live visual review. |
| Estimator and pricing integrity | 4.0 | Four specialized engines, server-side verification, owner-config validation and broad unit coverage. |
| Lead capture and CRM | 3.3 | Solid server-side intake, identity controls and admin workflows; Turnstile off and sensitive access-data handling weak. |
| Booking and recurring operations | 2.8 | Real availability/holds and manual workarounds, but 22 failed recurring worker runs and one real crew. |
| Documents and e-signature | 3.3 | Strong signing/executed-copy infrastructure; generic payment authorizations are a material legal/consent gap. |
| Payments and billing controls | 3.2 | Four successful payments and strong reconciliation scaffolds; automation activated without end-to-end proof. |
| Customer portal | 2.5 | Sound auth primitives, but zero production use, billing disabled and limited self-service. |
| Security and privacy | 3.1 | Good baseline controls and headers; access-code exposure, empty consent/retention, public unprotected repo, vulnerable toolchain. |
| Reliability, backup and monitoring | 3.5 | Active verified backups and alerts; recurring failure handling, stale alerts and key escrow gap. |
| Maintainability and owner independence | 2.8 | Extensive docs/tests but monolith admin, 141 tables, single admin and env-backed config require technical support. |

**Overall: 3.4 / 5 - controlled-operation maturity, not yet scale-ready.**

### Competitive position (category-level, not UI copying)

Compared with mature field-service platforms such as Jobber, Housecall Pro and ServiceTitan, Sparkling Standard has credible parity in public lead capture, estimates, job/booking information, CRM, invoices, document signing and owner-specific local flexibility. It trails those products in:

- dedicated recurring-payment enrollment, dunning and receivables automation;
- mobile workforce/dispatch depth and multi-technician scheduling assurance;
- native customer self-service (portal adoption, saved cards, self-serve changes);
- third-party accounting/payroll and communications integrations;
- enterprise support, audit and security operations.

Its advantages are low cost, direct owner control, custom local pricing/estimate rules, integrated e-signature/document packets and an unusually tailored service model. Compete on reliability, response speed and genuine customer proof rather than copying competitor UI or expanding unproven feature breadth.

### Owner independence

- **Ready for owner daily use:** customer records, bookings, invoices, document sending and review, exceptions and reports are largely surfaced in the admin.
- **Not yet independent:** branch origin/calendar settings live in environment secrets rather than the owner UI; recurring-plan repair may require technical diagnosis; dependency upgrades and release/governance controls require engineering; recovery key custody and incident response assume the owner's Windows profile. Document these as operating dependencies rather than pretending full autonomy.

---

## 20. Prioritized Findings Register and Remediation Roadmap

### Severity definitions

- **P0:** Active existential/critical condition requiring immediate stop-ship or incident response.
- **P1:** High-impact security, legal, financial or operational risk; close before scaling or relying on the capability.
- **P2:** Material risk or functional gap; schedule within the next operating cycle.
- **P3:** Quality, hygiene or assurance improvement; plan within the quarter.
- **P4:** Strategic opportunity or optional growth investment; no immediate risk.

**No P0 findings were confirmed in this read-only snapshot.**

### P1 findings

#### F-01 [P1] Access instructions are over-collected, stored in plaintext and insufficiently redacted

- **Category:** Privacy / data protection / access control.
- **Evidence:** `docs/operations/PROPERTY-ACCESS-SECURITY.md:26` states the website never receives or stores access codes; however `src/components/FacilityEstimateForm.astro:424` publicly collects `access_notes` with an alarm/keys placeholder, `src/lib/forms/lead-notification.ts:719` forwards it, and `src/lib/documents/signing-fields.ts:154` collects `access_instructions` up to 1,500 characters. Production has 10 of 16 signing requests with access instructions (3 with code/gate terms), 2 of 22 properties with access/parking/internal notes and 1 lead with access-related text. `src/lib/admin/crm.ts:455-457` redacts only `internal_notes`, while `access_notes`/`parking_notes` remain in customer detail for any actor with `customer.read`; manager and finance roles carry that permission. `functions/api/employee/me.ts` includes `access_notes` in lead/solo job instructions. `retention_policies` is empty.
- **Impact:** High risk of unnecessary collection and broad exposure of gate/alarm/entry details through admin roles, e-mail, backups, support screens and signed packets; direct contradiction with published privacy/security policy; legal/trust exposure on customer account compromise.
- **Corrective action:** Remove access-code collection from public lead forms immediately. Replace free-text fields with a clearly separated access-method workflow (lockbox, key, call owner) stored only for active jobs; application-level encryption or tokenization for secret values; strict owner/assigned-crew field-level access; redact from generic customer APIs/manager/finance roles; purge after service completion/cancellation; update SOP.
- **Estimated effort:** M (1-2 weeks including data cleanup and role/UI changes).
- **Dependencies:** Owner/legal policy decision; encryption key management; data migration/redaction plan; no external paid tool required.
- **Acceptance criteria:** Public forms collect no access/alarm codes; access fields are encrypted or tokenized at rest and masked in APIs/UI; automated tests prove manager/finance/other customer.read roles cannot retrieve them; all existing signing/property records containing access codes are remediated or explicitly held with owner/legal approval; retention cleanup leaves 0 post-service access secrets.

#### F-02 [P1] Signed recurring payment authorizations are generic and inconsistent with current plan terms

- **Category:** Legal records / payment consent / financial controls.
- **Evidence:** 8 of 10 signed requests across 4 customers include `Recurring Payment Authorization`; all 8 copies are identical generic template copies (2,960 chars; template SHA-256 `63a3bc7b18ab4d831678ef53fc94dceeb03e9a998905cf497a7c4d0a12f1fd6f`; 0 template variables). They do not state customer/property/service, frequency, per-charge maximum, expiry, first charge date or unambiguous timing; the executed packet retains historical biweekly `$200` terms while the active plan is weekly `$180` from 2027-01-01. All 10 signed requests also include the one-time `Saved Payment Method Authorization`. Production has 0 `payment_authorizations`, 0 `saved_payment_methods`, 0 `payment_method_consents`, 0 enrollments and 0 payment preferences.
- **Impact:** Unclear or unenforceable recurring-charge consent; chargeback/dispute and consumer-protection risk; historical records do not evidence the terms the business may want to bill under.
- **Corrective action:** Use the new review/link workflow to flag and exclude all generic/old authorizations from automatic charging; create transaction-specific, customer/plan-specific authorization templates with clear variables, maximum charge, expiry, timing, cancellation and ACH/card terms; require fresh signatures; link executed copy/SHA to structured authorization and subscription records; preserve original signed records immutably; obtain legal review before first auto-charge.
- **Estimated effort:** L (legal/template work plus product workflow; 2-4 weeks).
- **Dependencies:** Owner/counsel approval of terms; existing authorization-reconciliation service and schema; plan-pricing correctness; no live card enrollment until complete.
- **Acceptance criteria:** 0 active automatic-charge enrollments rely on generic or mismatched authorization; every enrollment links to an immutable executed customer-specific document with matching plan/price/limit/timing; dashboard shows unresolved historical authorizations clearly; test charge references the matching authorization; legal sign-off recorded.

#### F-03 [P1] Recurring synchronization fails on past-start plans and does not self-heal or close alerts

- **Category:** Booking / recurring operations / reliability.
- **Evidence:** `recurring_worker_runs` has 22 failed and 27 completed runs; the 22 failures are consecutive from 2026-12-19 through the latest scheduled run at 2026-12-25T09:00:08Z. The 25 December run scanned 2 plans and reported `past_start_unscheduled (2026-12-18)` plus `property_coordinates_missing` for plan `rec_1d809bc1-...`, despite valid active-property coordinates. The code clears `eligibleDates` when a past start is unscheduled (`src/lib/admin/recurring-schedule.ts:1048-1063`). An action at 2026-12-25T19:59Z manually created eight occurrences for the plan through 2027-02-19, and the plan now reads `fully_scheduled`; the scheduled worker has not yet had a post-repair run. Operational alert `recurring_worker` has been acknowledged since 2026-12-05 and is unresolved.
- **Impact:** Active recurring customers can remain unscheduled indefinitely unless the owner manually repairs the plan; future revenue and service commitments are exposed; an acknowledged alert can remain open while failures continue.
- **Corrective action:** Adjust recurring sync so a missed historical anchor requires explicit owner resolution but does not permanently suppress future dates once an approved future date exists; correct the spurious `property_coordinates_missing` error path and add regression tests; automatically re-open/escalate unresolved sync alerts and resolve them only after a successful scheduled check; add a post-repair successful worker run verification and dashboard status.
- **Estimated effort:** M (3-7 days including tests and careful schedule semantics).
- **Dependencies:** Owner policy on missed past occurrences; recurring scheduling state machine and existing test harness; production-safe release.
- **Acceptance criteria:** A plan with a past anchor and approved future date schedules its future horizon without requiring database edits; worker runs succeed on the next scheduled tick; alert opens/escalates/resolves based on verified condition; production active plans are fully scheduled through the defined horizon; regression and browser tests pass.

#### F-04 [P1] Payment automation gates are enabled without end-to-end production acceptance

- **Category:** Payments / financial readiness.
- **Evidence:** All four Stripe admin gates (`ADMIN_STRIPE_BILLING_ENABLED`, saved cards, off-session, automatic collection) are `true`. Production has 0 `saved_payment_methods`, 0 `payment_method_consents`, 0 `payment_method_enrollments`, 0 `payment_authorizations`, 0 `customer_payment_preferences`, 0 `card_charge_requests`; existing payments total 4/`$782.00` from one-time flows and no saved card. Prior verification records explicitly state saved-card/off-session/autopay acceptance and a live charge were not performed; latest deployment retains the gates on. This audit performed none.
- **Impact:** The first customer who enrolls in saved cards/automatic collection becomes the first production test. Incorrect amounts, collection timing, failure handling or consent state could cause customer harm, chargebacks or manual remediation.
- **Corrective action:** Keep automation unavailable to customers until controlled acceptance is completed; run an owner-authorized end-to-end scenario for consent capture, card enrollment, off-session charge (if permitted), receipt/webhook, idempotency, failure/dunning/retry, cancellation and refund; verify ledger and communication events; document rollback/disable procedure; monitor first live transactions.
- **Estimated effort:** M (2-5 days primarily verification and owner coordination).
- **Dependencies:** Owner approval and Stripe test/live access; F-02 legal authorization; real or test cards handled per Stripe policy; no live charge without explicit authorization.
- **Acceptance criteria:** Documented successful end-to-end run with actual receipt/ledger/reconciliation evidence; failed-payment and cancellation paths verified; no stale/unverified gates presented as ready; owner sign-off and rollback plan recorded.

#### F-05 [P1] Consent and retention governance is not operational

- **Category:** Privacy / compliance / data lifecycle.
- **Evidence:** `customer_consents`, `retention_policies` and `legal_holds` all have 0 production rows; code search finds only a delete of `customer_consents` and no insert, while retention/legal-hold APIs exist. Production retains 46 expired admin sessions, 30 expired booking holds and 10 signing requests with access instructions; photo/marketing consent exists only inside document text/signatures when present, not a queryable revocable registry. Data deletion/anonymization paths exist but no retention schedule is configured.
- **Impact:** Cannot reliably prove, revoke or honor photo/marketing consent; sensitive and expired data retained beyond operational need; regulatory/consumer-rights and audit exposure.
- **Corrective action:** Define owner-approved retention schedule per record class; implement consent inserts/updates/revocations linked to customer and document version; schedule purge/anonymization with legal-hold override; clean expired sessions/holds/access notes; provide export/audit evidence and tests; document customer privacy request procedure.
- **Estimated effort:** L (2-4 weeks).
- **Dependencies:** Legal/owner decisions on retention periods and lawful basis; existing storage/audit APIs; deployment and migration plan.
- **Acceptance criteria:** Active retention policies and legal-hold process exist in production; every photo/marketing consent has a structured record and revocation path; expired sessions/holds are purged on schedule; legal hold blocks deletion in tests; audit report can list/export consent/retention status.

#### F-06 [P1] Critical/high vulnerabilities in build dependencies

- **Category:** Security / supply chain / dependencies.
- **Evidence:** Local `npm audit --json` output: total 17 (2 critical, 10 high, 4 moderate, 1 low). Direct `astro ^5.13.0` is critical with multiple advisories and fix available only via semver-major `astro@7.5.3`; transitive `vite` is critical; `sharp`, `undici`, `css-select`, `domutils`, `zod`, `parse5` carry high/moderate advisories. `package.json` pins Astro 5.x.
- **Impact:** Build/CI and developer-machine compromise risk, generated-output integrity risk, and future maintenance pressure. Static production output reduces direct server-runtime exposure, so this is not recorded as an active production breach.
- **Corrective action:** Plan a staged Astro/Vite major upgrade on a branch; update Node compatibility and lockfile; resolve breaking changes; rerun full `npm test`, `npm run verify`, browser suite and smoke; add dependency update automation and advisory review; confirm `npm audit` is clean or exceptions are documented with owner acceptance.
- **Estimated effort:** M-L (1-3 weeks depending on breaking changes).
- **Dependencies:** Engineering time; current 45-page build and 69 browser files as safety net; no new paid service.
- **Acceptance criteria:** Patched supported toolchain builds production; 0 critical/high vulnerabilities (or documented accepted exceptions); CI green; lockfile and upgrade evidence committed through normal release process.

### P2 findings

#### F-07 [P2] Repository and release governance does not require review or status checks

- **Category:** Change control / supply chain.
- **Evidence:** GitHub repository is public (`private:false`); `main` branch has no protection (GitHub branch-protection API returned 404); production deploys from `main` via Cloudflare Pages; GitHub Actions has 14 secret names and workflow triggers on pushes to `main`/`production-safe`; no required human approval deployment environment was evidenced.
- **Impact:** A compromised maintainer credential or token with write access can push unreviewed code to production, bypassing review; public source also enables targeted attack research.
- **Corrective action:** Enable branch protection/rulesets requiring CI (`validate` and `browser`) and review on `main`/`production-safe`; restrict force pushes/deletions; use a protected GitHub environment or deployment approval for production; least-privilege workflow tokens; enable secret scanning/push protection; decide deliberately whether the repo must remain public.
- **Estimated effort:** S (hours, owner/GitHub admin).
- **Dependencies:** Owner GitHub admin access and readiness to adjust collaboration workflow.
- **Acceptance criteria:** Direct push to protected branches rejected; required checks enforced; production deployment has explicit approval or equivalent gate; secret scanning enabled; no secrets in repository history/current tree.

#### F-08 [P2] Branch configuration is split across D1 and environment secrets; stale setup/test secrets remain

- **Category:** Configuration management / least privilege.
- **Evidence:** Production D1 branches for Pensacola (`active/live`) and Tampa (`inactive/setup`) both have `origin_lat/lng` NULL and `calendar_id` empty, while live booking health uses environment-backed `TRAVEL_ORIGIN` and `GOOGLE_CALENDAR_ID` (`connected: true`). Production secret inventory still contains `ADMIN_SETUP_CODE`, `GIFT_ADMIN_SETUP_CODE` and `STRIPE_TEST_SECRET`.
- **Impact:** Owner-visible settings can misrepresent the actual active configuration; branch activation/readiness can drift; unnecessary secrets increase exposure if a token leaks.
- **Corrective action:** Establish one authority per setting (DB with explicit env bootstrap/override), reflect effective configuration truthfully in admin, add startup/check diagnostic for mismatches, remove/rotate obsolete setup/test secrets and verify no code path relies on them.
- **Estimated effort:** S-M.
- **Dependencies:** Owner/Cloudflare env access; migration or documented precedence; branch launch checklist.
- **Acceptance criteria:** Production admin reports effective origin/calendar source accurately; branch config tests prove precedence; obsolete secret names removed; Tampa setup cannot claim readiness without required fields; config docs match behavior.

#### F-09 [P2] Live legacy `/gift-admin/` page is a dead authentication surface

- **Category:** UX / security hygiene / legacy surface.
- **Evidence:** `GET https://sparkling-standard.com/gift-admin/` returns 200 with a password/setup UI; `/api/gift-auth` returns `410 {"error":"gift_admin_retired_use_admin_signin"}`, and the page's form cannot reach a usable session. `/api/gift-admin` now expects the canonical admin actor/DB session (401 unauthenticated). Code in `functions/api/gift-auth.ts:133-137` and `:169-171` confirms retirement when DB exists.
- **Impact:** Misleading dead end for the owner; unnecessary legacy auth UI and old documentation references; residual exposure surface.
- **Corrective action:** Remove or redirect `/gift-admin/` to `/admin/` (gift section); remove obsolete scripts/docs/links; add a deployment test ensuring redirect or no legacy form; keep canonical gift administration path tested.
- **Estimated effort:** S.
- **Dependencies:** Confirm canonical admin gift UI covers all needed actions (it is the deployed path).
- **Acceptance criteria:** No production page renders retired gift password UI; route redirects or is 404/noindex; no JS calls retired `/api/gift-auth`; canonical admin workflow tested.

#### F-10 [P2] Customer portal is not yet a complete or validated self-service channel

- **Category:** Product completeness / customer experience.
- **Evidence:** Production portal tokens/sessions/requests/audit = 0; `PORTAL_BILLING_ENABLED` not present in production secrets; `portalSnapshot` is read-only appointments/recurring/invoices/documents/requests; no self-serve profile edit, reschedule, saved-card/autopay, or session/device management; executed copy download serves `.txt` in `functions/api/portal/document.ts`.
- **Impact:** Limited customer convenience; owner absorbs routine requests; document-download experience inconsistent with signed PDF expectation; adoption unproven.
- **Corrective action:** Fix executed-copy PDF delivery; define minimal portal MVP (profile/contact correction request, appointment requests, invoice payment link, signed doc PDF); decide/configure billing portal if wanted; add session visibility/revoke and user acceptance tests; pilot with a consenting customer before promotion.
- **Estimated effort:** M-L.
- **Dependencies:** Owner product decision; `PORTAL_BILLING_ENABLED`/Stripe configuration; customer pilot; email deliverability verification.
- **Acceptance criteria:** A real portal login, PDF download, invoice payment link (or clear disabled state), request submission and logout pass in production; sessions revocable; no cross-customer access in tests; owner signs off on supported capabilities.

#### F-11 [P2] Alert lifecycle and application observability are incomplete

- **Category:** Monitoring / incident response.
- **Evidence:** 2 of 7 operational alerts are acknowledged and unresolved (`recurring_worker` since 2026-12-05; `new_inquiries` refreshed 2026-12-25); 4 dismissed; 1 resolved. Recurring worker remains failed on latest scheduled run. Production secret names include no application APM/Sentry integration; monitoring relies on Cloudflare/provider logs, D1 events and emails.
- **Impact:** Known failures can remain hidden behind stale acknowledgement; no latency/error dashboards or alert-owner lifecycle; slower detection of regressions outside booking/backup probes.
- **Corrective action:** Add expiry/reopen/escalation policy for acknowledged alerts; automatically resolve only when a verified check passes; connect worker/manual sync status to alert state; add lightweight error/latency monitoring and SLO dashboards using available Cloudflare logs/analytics and test alerts; document incident ownership and review cadence.
- **Estimated effort:** M.
- **Dependencies:** Cloudflare observability/log access; define alert ownership; existing operational alert tables/notification channels.
- **Acceptance criteria:** Stale acknowledged alerts auto-escalate after defined TTL; recurring worker alert resolves after a successful scheduled run; key API error/latency alerts tested; incident runbook reviewed with owner.

#### F-12 [P2] Bot protection is not configured on public lead intake

- **Category:** Abuse prevention / operational quality.
- **Evidence:** `/api/lead-readiness` reports `turnstile: false`; no `TURNSTILE_SECRET_KEY` in production secret names. Lead route has DB-backed rate limits and a honeypot, but no challenge token when secret is absent.
- **Impact:** Spam or automated inquiry submissions can consume D1/email resources, pollute lead counts and waste owner follow-up time.
- **Corrective action:** Enable Cloudflare Turnstile (free tier) with server verification and preserve rate limiting/honeypot; tune thresholds; add alert for lead spikes; avoid putting CAPTCHA friction on returning customers where possible.
- **Estimated effort:** S.
- **Dependencies:** Cloudflare account/Turnstile widget keys; owner-approved UX.
- **Acceptance criteria:** Lead readiness reports Turnstile configured; missing/invalid token rejected server-side; legitimate submissions pass tests; spam metrics monitored; no user PII in challenge diagnostics.

#### F-13 [P2] Single-owner and single-crew continuity risk

- **Category:** Business continuity / operational resilience.
- **Evidence:** 1 active admin user (owner) with MFA; 1 active/bookable team member; no manager/finance/employee logins; 3 active recurring plans; dispatch is assigned `analysis_only`/paused. Production backup/keys also depend on owner environment.
- **Impact:** Illness, travel, device loss or account recovery event can halt both delivery capacity and administrative control; no alternate approver or recovery administrator exists.
- **Corrective action:** Recruit/activate at least one additional bookable crew member; establish a second least-privilege admin/backup operator with MFA and tested emergency access; document break-glass/recovery procedure and off-machine backup key custody; verify dispatch readiness; review insurance/continuity plan.
- **Estimated effort:** M-L (business/hiring, plus access setup).
- **Dependencies:** Owner hiring/delegation decisions; staffing; MFA/role onboarding; backup key escrow.
- **Acceptance criteria:** At least two active bookable resources and two tested recovery administrators exist; emergency access runbook exercised; dispatch readiness not solely one person; backups recoverable without one PC.

#### F-14 [P2] Backup recovery still depends on one device/key possession despite verified offsite copies

- **Category:** Disaster recovery.
- **Evidence:** Backup pipeline is strong (75 success/5 failure; latest Dec 25; schedule enabled; 40 verification/restore summaries). However recovery key material and OneDrive authorization reside on the owner's Windows machine/DPAPI profile; no evidence of sealed key escrow or clean-machine restore test was found in this audit. Intermittent failures occurred 2026-11-25, 2026-11-26 and 2026-12-04.
- **Impact:** Loss of the Windows profile/device could make encrypted offsite archives unrecoverable; failure bursts could leave gaps if alerts are missed.
- **Corrective action:** Escrow the encryption/recovery key in a sealed offline secondary location or with counsel/co-custodian; document key recovery; periodically restore from cloud copy on a clean machine; surface latest backup + latest restore-test status in admin; continue provider verification and retention checks.
- **Estimated effort:** S-M.
- **Dependencies:** Owner/counsel key custody; clean test environment; existing backup workflows.
- **Acceptance criteria:** Documented clean-machine restore from offsite copy passes without original Windows profile; key escrow receipt recorded; latest backup and restore timestamps visible; failure alert triaged within 24h.

#### F-15 [P2] CSP and cookie/origin hardening remain incomplete

- **Category:** Web security hardening.
- **Evidence:** Live CSP allows `'unsafe-inline'` in `script-src` and `style-src`; admin session cookie is `ss_ops` rather than `__Host-` prefixed and sets Secure conditionally on protocol; auth helpers accept a missing `Origin` in `sameOrigin()` checks (state-changing admin APIs still require CSRF header/token). No evidence of exploitation.
- **Impact:** Weakens defense-in-depth against script injection and cookie-scope confusion; missing-Origin acceptance is unnecessary for browser-initiated requests.
- **Corrective action:** Move inline scripts to bundled modules or use hashes/nonces; remove `'unsafe-inline'` from script-src; set `__Host-ss_ops` with Secure always; reject missing/unexpected Origin on auth POSTs where compatible with non-browser/monitoring callers; add tests and CSP reporting in report-only mode first.
- **Estimated effort:** M.
- **Dependencies:** Astro/static script refactor; careful browser tests; admin/employee login integration.
- **Acceptance criteria:** CSP contains no `'unsafe-inline'` for scripts; browser tests pass; admin cookie has `__Host-` prefix and Secure; auth origin tests cover cross-origin and missing-origin cases; no auth UX regression.

#### F-16 [P2] Operational documentation is materially stale

- **Category:** Documentation / knowledge management.
- **Evidence:** `docs/operations/PLATFORM-STATUS.md` says last reviewed 2026-11-30, with latest entries 2026-12-01; current deployment is 2026-12-25 at 81 migrations; older audit/status docs cite 70 migrations, 124 tables and missing backup secrets/token rotation that no longer reflects current state. Current verification docs are newer, but the designated status page is not the single current truth.
- **Impact:** Owners/agents can make wrong operational or security decisions from stale migration counts, secret assumptions and release status.
- **Corrective action:** Update `PLATFORM-STATUS.md` and current operational docs in the same release as code; add a validation/check for last-reviewed metadata and key counters; archive old snapshots clearly; link the newest verification evidence.
- **Estimated effort:** S (per release; ongoing discipline).
- **Dependencies:** Release checklist/owner sign-off.
- **Acceptance criteria:** Status page matches current HEAD/deployment/migration/test counts on audit date; no contradictory current-status claims in active docs; CI/docs check flags stale review date.

#### F-17 [P2] Maintainability is concentrated in a very large admin monolith and a 141-table schema

- **Category:** Maintainability / engineering resilience.
- **Evidence:** `src/scripts/admin.ts` is 13,969 lines; `src/lib/documents/service.ts` 3,535; `src/lib/admin/recurring-schedule.ts` 1,920; 79 API modules; 141 application/internal tables and 81 migrations, with many modules unused in current production (0 commercial proposals/contracts, 0 payroll/time events, 0 portal sessions, 0 gift rows, dispatch paused).
- **Impact:** Higher regression risk and onboarding burden; changes to one workflow can affect many admin screens; unused surface widens maintenance/security review scope.
- **Corrective action:** Do not rewrite; extract bounded modules when touching each workflow; add contract/e2e tests around extraction; document module ownership and feature inventory; retire or clearly flag unused features; use static type/check gates.
- **Estimated effort:** Ongoing M; prioritize extraction alongside F-01/F-03/F-10 work.
- **Dependencies:** Engineering capacity; tests as safety net; owner prioritization.
- **Acceptance criteria:** New workflow code avoids adding to the monolith where a module boundary exists; admin browser/unit suite stays green; feature inventory labels dormant vs active capabilities; documented ownership map exists.

### P3 finding

#### F-18 [P3] Assurance coverage is narrower than the product surface

- **Category:** Quality assurance / accessibility / performance.
- **Evidence:** CI installs and runs Chromium only; no Firefox/WebKit browser job, no axe-core/WCAG 2.2 automated audit, no Lighthouse/performance budget in `.github/workflows/validate.yml`; 69 browser tests cover important flows but not every admin viewport/state; no physical-device verification in this audit.
- **Impact:** Browser-specific regressions, subtle accessibility failures or performance regressions can ship undetected; owners may overestimate test coverage as certification.
- **Corrective action:** Add Firefox/WebKit smoke subsets (free in Playwright), axe-core automated checks on key public/admin pages, Lighthouse/Web Vitals checks with pragmatic budgets, and an explicit manual release checklist for visual/mobile spot checks.
- **Estimated effort:** M.
- **Dependencies:** CI minutes on GitHub-hosted runners; no paid tool needed.
- **Acceptance criteria:** CI runs representative Firefox/WebKit smoke and automated accessibility checks; key pages meet agreed performance budgets; release checklist includes manual visual sign-off and results recorded.

### P4 strategic opportunities (not defects)

- **O-01:** Pilot and promote the customer portal with a consenting customer once F-10 is closed.
- **O-02:** Enable Google review invitation automation per branch only after delivery quality and suppression rules are owner-verified.
- **O-03:** Complete the Tampa branch readiness checklist and configure its origin/calendar/pricing before public activation.
- **O-04:** Build a structured customer-specific saved-card/autopay enrollment flow once F-02 and F-04 are accepted.
- **O-05:** Productize a simple owner-facing readiness dashboard (payments, worker health, backups, alerts, retention) using existing D1/admin infrastructure.

### Remediation sequence

#### Now (0-7 days)

1. **F-01:** stop public access-code collection; redact access/parking fields from generic customer APIs; restrict by role/assigned job; begin encrypted/tokenized storage and cleanup plan.
2. **F-03:** fix recurring-worker conflict handling and spurious error; verify next scheduled run; define alert resolution/escalation; confirm all active plans scheduled.
3. **F-02/F-04:** freeze automatic charging for generic/legacy authorizations; schedule owner/legal approval and controlled payment acceptance; do not market saved-card/autopay as ready until accepted.
4. **F-06:** begin Astro/Vite major upgrade on an isolated branch with full tests; assess breaking changes and schedule release.
5. **F-09:** remove/redirect `/gift-admin/`; remove stale setup/test secrets after verification.

#### Next (8-30 days)

6. **F-05:** implement owner-approved retention schedule, consent registry and cleanup jobs; purge expired sessions/holds after validating no operational need.
7. **F-07:** enable branch protection, required checks, production approval and secret scanning.
8. **F-08:** consolidate branch/env configuration source of truth and reflect effective settings in admin.
9. **F-11/F-12:** alert lifecycle improvements and Turnstile activation.
10. **F-14:** key escrow and clean-machine restore rehearsal.

#### Then (31-90 days)

11. **F-10:** portal MVP fixes (PDF download, pilot, billing decision, session management).
12. **F-13:** second bookable crew member and backup administrator/emergency access.
13. **F-15:** CSP/cookie hardening without breaking browser workflows.
14. **F-16/F-17/F-18:** documentation refresh, incremental module extraction and assurance expansion.
15. **O-01 to O-05:** pursue growth opportunities only after the P1/P2 controls above are stable.

---

*End of audit report. All findings are based on the observed repository and production snapshot on 2026-12-25. No live customer or financial mutation was performed.*
