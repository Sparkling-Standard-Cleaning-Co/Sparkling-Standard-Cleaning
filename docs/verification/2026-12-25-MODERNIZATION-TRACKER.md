# Enterprise Modernization Implementation Tracker

**Last updated:** 2026-12-25  
**Branch:** `production-safe`  
**Latest validated checkpoint:** Final integrated validation on `production-safe` at `fb13995` (documentation/line-ending closeout follows)  
**Baseline:** `4c89e0f` (session start; earlier baseline `bdb93e5`)  
**Production deployment:** unchanged `2f2e495b-d34f-4985-b63b-6e97911e0de6` from `5156a97`. No push/deploy performed.  
**Migrations:** repository has 86 migrations (`0082` tasks, `0083` pipeline, `0084` portal request kinds, `0085` draft retention proposals, `0086` job issue reports; unapplied to production; production remains at 81).  
**Final integrated verification (2026-12-25):** `npm run verify` passed (`astro check` 0 errors, 45 pages built, 2,716 internal links validated, source integrity passed); `npm test` **1,369 tests — 1,368 pass, 1 pre-existing skip, 0 fail**; full Chromium browser suite **310/310 pass**; `npm audit` **0 vulnerabilities**. Evidence: `docs/verification/2026-12-25-FINAL-MODERNIZATION-VALIDATION.md`.

Status keys: `Done`, `Partial`, `Open`, `Blocked`, `Decision`.

## Releases

| Release | Status | Evidence / next gate |
| --- | --- | --- |
| A - Stabilization | Partial | Access-data containment, customer close/gift fixes, dependency remediation (Astro 7.5.3 + overrides, audit 0, CI audit gate). Open: encrypted vault/audited reveal/retention, GitHub protection, backup escrow/restore, recurring worker post-fix observation, Stripe acceptance, F-02/F-05/F-15. |
| B - CRM foundation | Done (Phase 1) | Shared admin tokens/components; 10-destination icon sidebar with collapsible rail, pinned Settings, contextual secondary navigation per destination, legacy deep links preserved, permission-filtered global search and contextual + Create, Today command center, Customer 360 with eight lazy-loaded tabs, persistent header, URL/deep-link/Back-Forward routing, directory segments and confirm-protected archival, and the task foundation (migration 0082 + API + Today/Sales/Customer surfaces). |
| C - Operational/sales workflows | Partial | Inquiry-centered sales pipeline implemented on authoritative `leads` (migration 0083: eight stages, owner, next action, follow-up due, estimated value, lost reason, last contact, stage history; board/list views, filters, stage moves with mandatory lost reason, follow-up editing, contact logging, linked task creation and lead-detail context). Human tasks implemented. Dispatch & Coverage moved under Schedule; employee My Day now supports interactive checklist completion and job issue reporting to the Job File (migration 0086). Unified estimate/booking consolidation and finance/doc contextual flows open. |
| D - Portal/payment completion | Partial | Portal serves original stored executed PDF with signed-text fallback; estimates and booking requests, cancellation/profile request kinds (migration 0084), appointment-scoped requests, marketing communication preference, active-session visibility/revocation and secure billing portal gating are implemented. Pilot with a real customer, Stripe test-mode acceptance and saved-card/autopay rollout remain open. |
| E - Intelligence/field | Partial | Reports workspace now returns metric dictionary, receivables aging, retention, conversion, lead-source performance, labor hours, duration variance, scheduling utilization, recurring-worker reliability, quality and profitability-readiness (missing costs explicitly listed) with branch scoping and documentation (`docs/operations/REPORTING-METRIC-DICTIONARY.md`). Mobile My Day, session intelligence, consent/retention operationalization open. |
| F - Closeout | Open | Cross-browser, visual QA, obsolete route retirement, final audit rerun open. |

## 40 audit recommendations

| ID | Status | Note |
| --- | --- | --- |
| F-01 | Partial | Public lead/form code collection removed; server key block; owner-only admin access fields preserved. Encrypted vault, audited reveal/expiry/retention, historical derivative review open. |
| F-02 | Open | Customer/plan-specific recurring authorization replacement. |
| F-03 | Partial | Code fixed and tested: approved future occurrence resolves a missed past anchor without backfilling the missed date; past-anchor conflicts no longer emit spurious property-coordinate errors; `recurring.worker_failures` auto-resolves only after a completed scheduled worker run supersedes the failure and shows verification status. Production post-deploy observation of a normal scheduled run remains a release acceptance step. |
| F-04 | Open | Stripe test-mode/live acceptance not run; gates unchanged. |
| F-05 | Partial | Ten proposed retention policies seeded as draft with automatic cleanup off (`0085`, `docs/operations/RETENTION-POLICY-PROPOSALS-2026-12-25.md`) for owner/counsel review; consent registry now records lead Terms/Privacy acceptance and portal marketing opt-in/opt-out rows; legal-hold infrastructure exists. Owner approval, scheduled purge/anonymization activation, photo/marketing consent coverage across all channels and production policy activation remain open (no deletion performed). |
| F-06 | Done | Astro `7.5.3`, sitemap `3.7.8`, check `0.9.12`; overrides `css-select 7.0.0`, `css-what 8.1.0`, `domutils 4.1.2`; `npm audit`: 0; CI audit gate added; `verify` passes. |
| F-07 | Blocked | GitHub branch protection/secret history require admin credential/decision. |
| F-08 | Open | Single config source/legacy secrets cleanup. |
| F-09 | Partial | Dead admin gift link removed; legacy `/gift-admin/` page retirement pending approval. |
| F-10 | Partial | Portal serves stored original executed PDF, labels signed-text fallback, shows estimates/booking requests, appointment-scoped reschedule/cancellation and profile requests, communication preference, active-session revoke and secure billing portal gating; remaining owner pilot (`O-01`) and Stripe acceptance (`F-04`) open. |
| F-11 | Partial | Recurring-worker alert auto-resolution now requires a completed scheduled run and exposes `workerStatus` verification; broader stale-alert escalation policy, observability dashboards and incident ownership remain open. |
| F-12 | Open | Turnstile not enabled. |
| F-13 | Decision | Second bookable crew/backup admin; owner/business. |
| F-14 | Blocked | Recovery-key escrow requires secure custody decision; restore rehearsal not complete. |
| F-15 | Open | CSP/cookie/origin hardening. |
| F-16 | Partial | SOP + verification docs updated; broad status refresh open. |
| F-17 | Partial | New work extracted into `src/lib/admin/tasks.ts`, `functions/api/admin/tasks.ts` and `functions/api/admin/search.ts`; `src/scripts/admin.ts` remains a large monolith and incremental extraction continues. |
| F-18 | Partial | Final integrated Chromium suite **310/310 pass**; unit suite **1,369 (1,368 pass, 1 pre-existing skip)**; full verify passed. Cross-browser (Firefox/WebKit), axe WCAG automation and Lighthouse/performance budgets still open. |
| UX-01 | Done (Phase 1) | Ten-destination navigation now has contextual secondary views only for the active primary destination; Settings separated; collapse state persists; mobile drawer works; legacy `?view=` links route into the owning destination. |
| UX-02 | Done (Phase 1) | Customer 360 persistent header (identity, status, branch, contacts, next appointment, recurring status, balance, payment readiness, pending documents) and eight tabs (Overview, Activity, Schedule & Plans, Jobs, Billing & Payments, Documents, Properties, Notes & Files) with tab-specific lazy API loading, URL/deep links, Back/Forward, unified activity timeline, directory segments, financial visibility gating and confirm-protected archival. |
| UX-03 | Done (Phase 2) | Inquiry-centered pipeline uses authoritative `leads` (no duplicate opportunity entity): eight stages, assignment, next action, follow-up due date, last contact, estimated value (stored/estimate/payload), source, service, stage history, lost reason, linked tasks/estimates/communications in lead detail; board and list views with owner/follow-up/search filters; test/duplicate/archived records excluded from metrics. Human tasks integrated in Today, Sales and Customer 360. |
| UX-04 | Done (Phase 1) | Primary and secondary destinations hide when permissions are missing (including promotions/storage/settings permissions added); deep links deny unauthorized views; initial landing chooses the first permitted view; global Create options are permission-filtered; search API filters by permission and branch. |
| UX-05 | Done (Phase 1) | `?view=` routing restored with contextual subnav; customer directory filters/pagination plus `customer=`/`tab=` record deep links; browser Back/Forward restores view, customer and tab; free-text search/PII is never written to URLs; permission-filtered global search and contextual + Create menu added. |
| UX-06 | Done (Phase 1) | Today dashboard is a daily command center: actionable KPI cards, today's schedule with crew/staffing and job/customer actions, seven-day upcoming list, human tasks/follow-ups with quick add and complete/reopen, permission-gated financial snapshot with overdue invoices/payment failures, system operational alerts, recent operational activity and collapsed health/history. |
| UX-07 | Open | Unified estimate/booking flow. |
| UX-08 | Partial | Schedule now owns Calendar & Requests, Recurring Plans, New Booking and Dispatch & Coverage (moved from Jobs); existing seven-day board, appointment dialogs, multi-cleaner dispatch and recurring occurrence controls remain. Explicit day/month/list-view switcher and richer appointment drawer polish remain open. |
| UX-09 | Open | Contextual document send and tab simplification. |
| UX-10 | Open | Guided autopay/authorization setup. |
| UX-11 | Partial | Shared semantic admin token/component layer added to `admin.css`; buttons/forms/tables/cards/status/mobile refined. Existing module markup still needs migration to shared component standards. |
| UX-12 | Open | Terminology/copy/error cleanup. |
| UX-13 | Partial | Mobile employee workspace shows assigned three-day jobs with instructions, crew, interactive checklist completion, job issue reporting (visible in the admin Job File), timeclock with job/rate selection, time history/corrections, training, shifts, approved earnings, time off and onboarding documents. Job-start/complete workflow, employee job photo capture and protected access reveal remain open. |
| UX-14 | Open | Unified communications history/contact log/consent preferences. |
| UX-15 | Partial | Reports workspace delivers documented metric dictionary, financial stages, aging, retention, conversion, lead sources, labor/duration/utilization, worker reliability, quality and profitability-readiness with explicit missing costs; per-metric row drilldown links and export remain open. |
| UX-16 | Open | Settings consolidation. |
| UX-17 | Partial | Customer Close fixed; gift dead link removed; contract tests limited (no full route matrix). |
| O-01 | Open | Portal pilot after fixes. |
| O-02 | Open | Review automation pilot. |
| O-03 | Decision | Tampa activation. |
| O-04 | Open | Saved-card/autopay rollout after F-02/F-04. |
| O-05 | Decision | QuickBooks/accounting export. |

## Additional directive requirements

| Requirement | Status |
| --- | --- |
| Encrypted property-access vault + audited reveal + expiration/retention | Open |
| Dependency vulnerability remediation + CI scan | Done (F-06) |
| GitHub branch protection / repo visibility review / secret history scan | Blocked on admin access/decision |
| Independently recoverable backup escrow + clean restore | Blocked on key custody decision; not rehearsed |
| Recurring worker reliability observation | Open |
| Stripe test-mode comprehensive acceptance | Blocked on Stripe test access/owner scope; not attempted |
| Customer portal completion and acceptance | Partial (executed PDF retrieval); rest open |
| Shared administrative design system | Partial (tokens/components and new surfaces use shared classes; legacy module markup still migrating) |
| 10-destination navigation restructure | Done (Phase 1: contextual subnav, collapse, mobile, role-aware hiding, global search, + Create) |
| Customer 360 | Done (Phase 1: header, 8 lazy tabs, timeline, directory segments, deep links, archival confirmation) |
| Unified sales pipeline + operational workflows | Partial (inquiry-centered sales pipeline + linked tasks done; unified booking/recurring, schedule workspace, finance/doc flows open) |
| Unified communications history | Open (Activity tab now consolidates existing communication records; standalone contact log/preferences open) |
| Reporting metric dictionary and first-party intelligence | Partial (reports + dictionary + operational quality/labor/worker metrics done; first-party traffic/session intelligence and drilldown/export open) |
| Consent/retention/session governance | Partial (consent rows for lead terms + portal preferences, draft retention proposals, legal holds; session intelligence/analytics and approved active retention cleanup open) |
| Browser/visual/performance acceptance | Partial; final Chromium 310/310 pass and screenshot set produced from fictional data; Firefox/WebKit, axe and performance budgets open. |
