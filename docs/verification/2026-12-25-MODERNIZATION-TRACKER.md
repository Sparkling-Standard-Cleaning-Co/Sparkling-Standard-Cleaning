# Enterprise Modernization Implementation Tracker

**Last updated:** 2026-12-25  
**Branch:** `production-safe`  
**Latest validated checkpoint:** `34052a1`  
**Baseline:** `bdb93e5` (initial checkpoint)  
**Production deployment:** unchanged `2f2e495b-d34f-4985-b63b-6e97911e0de6` from `5156a97`. No push/deploy performed.

Status keys: `Done`, `Partial`, `Open`, `Blocked`, `Decision`.

## Releases

| Release | Status | Evidence / next gate |
| --- | --- | --- |
| A - Stabilization | Partial | Access-data containment, customer close/gift fixes, dependency remediation (Astro 7.5.3 + overrides, audit 0, CI audit gate). Open: encrypted vault/audited reveal/retention, GitHub protection, backup escrow/restore, recurring worker post-fix observation, Stripe acceptance, F-02/F-05/F-15. |
| B - CRM foundation | Partial | Shared admin tokens/components; 10-destination icon sidebar with collapsible rail, pinned Settings, role-aware visibility and legacy workspace views retained in a scrollable secondary menu; Today and Customer 360 tabs, URL routing and search remain open. |
| C - Operational/sales workflows | Open | Pipeline/tasks/unified booking/recurring/finance/doc contextual flows not started. |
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
| F-17 | Open | Incremental admin extraction. |
| F-18 | Partial | Browser test preview orchestration fixed: shared static dist preview server, duplicate test ports corrected, concurrency 4 restored; full Chromium suite **305/305 pass**. Cross-browser/axe/performance budgets still open. |
| UX-01 | Partial | Primary sidebar replaced with 10 destinations (Today, Customers, Sales & Marketing, Schedule, Work, Finance, Team, Documents, Reports, Settings), icons, collapse preference, Settings separated; existing views remain reachable in compact Workspace views submenu. Full contextual-only secondary nav and view consolidation open. |
| UX-02 | Open | Customer 360 tabs/deep links/lazy timeline. |
| UX-03 | Open | Pipeline/ownership/tasks/lost reasons. |
| UX-04 | Partial | Existing permission-based hiding retained and applied to primary destinations (hide when all child views are inaccessible); URL/server deep-link denial remains open. |
| UX-05 | Partial | Workspace view is persisted in `?view=` and restored on refresh/deep link; browser Back/Forward switches views. Record/tab/filter URL state, global search, breadcrumbs and saved views remain open. |
| UX-06 | Partial | Today KPI metrics compacted and converted to actionable links for jobs/reservations, unassigned jobs, leads and invoices; inquiry wording simplified. Schedule/tasks/financial panels and unified work-item semantics open. |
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
| Shared administrative design system | Open |
| 10-destination navigation restructure | Open |
| Customer 360 | Open |
| Unified sales pipeline + operational workflows | Open |
| Unified communications history | Open |
| Reporting metric dictionary and first-party intelligence | Open |
| Consent/retention/session governance | Open |
| Browser/visual/performance acceptance | Partial; full Chromium suite 305/305 passes after orchestration fix; Firefox/WebKit, visual screenshots and perf budgets open. |
