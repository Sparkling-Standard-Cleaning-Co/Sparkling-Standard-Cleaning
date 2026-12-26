# Enterprise Modernization Implementation Tracker

**Last updated:** 2026-12-25  
**Branch:** `production-safe`  
**Latest validated checkpoint:** Phase 2 modernization commit on `production-safe` (parent `02b97ca`)  
**Baseline:** `bdb93e5` (initial checkpoint)  
**Production deployment:** unchanged `2f2e495b-d34f-4985-b63b-6e97911e0de6` from `5156a97`. No push/deploy performed.  
**Migrations:** repository has 83 migrations (`0082_admin_tasks.sql` and `0083_inquiry_sales_pipeline.sql` unapplied to production; production remains at 81).  
**Phase 2 verification:** `astro check` 0 errors; new pipeline unit tests 2/2 and browser test 1/1 pass. Phase 1 evidence: unit suite 1,361 tests (1,360 pass, 1 pre-existing skip); full Chromium 305/307 then targeted mobile helper fixes 9/9; new browser coverage 2/2. Full unit + browser suite rerun pending at next integrated milestone.

Status keys: `Done`, `Partial`, `Open`, `Blocked`, `Decision`.

## Releases

| Release | Status | Evidence / next gate |
| --- | --- | --- |
| A - Stabilization | Partial | Access-data containment, customer close/gift fixes, dependency remediation (Astro 7.5.3 + overrides, audit 0, CI audit gate). Open: encrypted vault/audited reveal/retention, GitHub protection, backup escrow/restore, recurring worker post-fix observation, Stripe acceptance, F-02/F-05/F-15. |
| B - CRM foundation | Done (Phase 1) | Shared admin tokens/components; 10-destination icon sidebar with collapsible rail, pinned Settings, contextual secondary navigation per destination, legacy deep links preserved, permission-filtered global search and contextual + Create, Today command center, Customer 360 with eight lazy-loaded tabs, persistent header, URL/deep-link/Back-Forward routing, directory segments and confirm-protected archival, and the task foundation (migration 0082 + API + Today/Sales/Customer surfaces). |
| C - Operational/sales workflows | Partial | Inquiry-centered sales pipeline implemented on authoritative `leads` (migration 0083: eight stages, owner, next action, follow-up due, estimated value, lost reason, last contact, stage history; board/list views, filters, stage moves with mandatory lost reason, follow-up editing, contact logging, linked task creation and lead-detail context). Human tasks implemented. Unified estimate/booking consolidation, recurring workspace and finance/doc contextual flows open. |
| D - Portal/payment completion | Partial | Portal now serves original stored executed PDF (`original-pdf`) with truthful signed-text fallback; remaining portal scope and Stripe acceptance open. |
| E - Intelligence/field | Open | Mobile My Day, reporting, communications history, session intelligence, consent/retention open. |
| F - Closeout | Open | Cross-browser, visual QA, obsolete route retirement, final audit rerun open. |

## 40 audit recommendations

| ID | Status | Note |
| --- | --- | --- |
| F-01 | Partial | Public lead/form code collection removed; server key block; owner-only admin access fields preserved. Encrypted vault, audited reveal/expiry/retention, historical derivative review open. |
| F-02 | Open | Customer/plan-specific recurring authorization replacement. |
| F-03 | Open | Recurring worker next normal run still must be observed; no artificial trigger; alert resolution not falsely marked. |
| F-04 | Open | Stripe test-mode/live acceptance not run; gates unchanged. |
| F-05 | Open | Consent registry, retention, legal holds/purge operational work. |
| F-06 | Done | Astro `7.5.3`, sitemap `3.7.8`, check `0.9.12`; overrides `css-select 7.0.0`, `css-what 8.1.0`, `domutils 4.1.2`; `npm audit`: 0; CI audit gate added; `verify` passes. |
| F-07 | Blocked | GitHub branch protection/secret history require admin credential/decision. |
| F-08 | Open | Single config source/legacy secrets cleanup. |
| F-09 | Partial | Dead admin gift link removed; legacy `/gift-admin/` page retirement pending approval. |
| F-10 | Partial | Portal serves stored original executed PDF and clearly labels signed-text fallback; full portal/journey/pilot open. |
| F-11 | Open | Alert lifecycle/observability. |
| F-12 | Open | Turnstile not enabled. |
| F-13 | Decision | Second bookable crew/backup admin; owner/business. |
| F-14 | Blocked | Recovery-key escrow requires secure custody decision; restore rehearsal not complete. |
| F-15 | Open | CSP/cookie/origin hardening. |
| F-16 | Partial | SOP + verification docs updated; broad status refresh open. |
| F-17 | Partial | New work extracted into `src/lib/admin/tasks.ts`, `functions/api/admin/tasks.ts` and `functions/api/admin/search.ts`; `src/scripts/admin.ts` remains a large monolith and incremental extraction continues. |
| F-18 | Partial | Full Chromium suite recorded 305/307 with two mobile navigation-helper timing failures fixed and rerun green; new phase 1 browser test 2/2. Cross-browser/axe/performance budgets still open. |
| UX-01 | Done (Phase 1) | Ten-destination navigation now has contextual secondary views only for the active primary destination; Settings separated; collapse state persists; mobile drawer works; legacy `?view=` links route into the owning destination. |
| UX-02 | Done (Phase 1) | Customer 360 persistent header (identity, status, branch, contacts, next appointment, recurring status, balance, payment readiness, pending documents) and eight tabs (Overview, Activity, Schedule & Plans, Jobs, Billing & Payments, Documents, Properties, Notes & Files) with tab-specific lazy API loading, URL/deep links, Back/Forward, unified activity timeline, directory segments, financial visibility gating and confirm-protected archival. |
| UX-03 | Done (Phase 2) | Inquiry-centered pipeline uses authoritative `leads` (no duplicate opportunity entity): eight stages, assignment, next action, follow-up due date, last contact, estimated value (stored/estimate/payload), source, service, stage history, lost reason, linked tasks/estimates/communications in lead detail; board and list views with owner/follow-up/search filters; test/duplicate/archived records excluded from metrics. Human tasks integrated in Today, Sales and Customer 360. |
| UX-04 | Done (Phase 1) | Primary and secondary destinations hide when permissions are missing (including promotions/storage/settings permissions added); deep links deny unauthorized views; initial landing chooses the first permitted view; global Create options are permission-filtered; search API filters by permission and branch. |
| UX-05 | Done (Phase 1) | `?view=` routing restored with contextual subnav; customer directory filters/pagination plus `customer=`/`tab=` record deep links; browser Back/Forward restores view, customer and tab; free-text search/PII is never written to URLs; permission-filtered global search and contextual + Create menu added. |
| UX-06 | Done (Phase 1) | Today dashboard is a daily command center: actionable KPI cards, today's schedule with crew/staffing and job/customer actions, seven-day upcoming list, human tasks/follow-ups with quick add and complete/reopen, permission-gated financial snapshot with overdue invoices/payment failures, system operational alerts, recent operational activity and collapsed health/history. |
| UX-07 | Open | Unified estimate/booking flow. |
| UX-08 | Open | Schedule workspace/drawer/availability. |
| UX-09 | Open | Contextual document send and tab simplification. |
| UX-10 | Open | Guided autopay/authorization setup. |
| UX-11 | Partial | Shared semantic admin token/component layer added to `admin.css`; buttons/forms/tables/cards/status/mobile refined. Existing module markup still needs migration to shared component standards. |
| UX-12 | Open | Terminology/copy/error cleanup. |
| UX-13 | Open | Mobile My Day/job execution. |
| UX-14 | Open | Unified communications history/contact log/consent preferences. |
| UX-15 | Open | Reporting metric dictionary/drilldown/profitability. |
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
| Reporting metric dictionary and first-party intelligence | Open |
| Consent/retention/session governance | Open |
| Browser/visual/performance acceptance | Partial; phase 1 full Chromium 305/307 then targeted mobile helper fixes green, new test 2/2; final full rerun before commit gate, Firefox/WebKit, visual screenshots and perf budgets open. |
