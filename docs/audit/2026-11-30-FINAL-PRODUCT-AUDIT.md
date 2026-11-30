# Final product audit - 2026-11-30

## 1. Executive verdict

Sparkling Standard is a live, unusually broad small-business operating platform. The public
website, four estimator engines, booking and lead pipeline, customer/CRM records, documents and
e-signature, invoicing, commercial accounts, employee/payroll tooling and encrypted backup system
are materially implemented and have substantial automated coverage. The platform is not a
prototype and is not dependent on a CMS or a paid application framework.

The correct near-term posture is **controlled operation, not unconstrained feature expansion**.
The product is commercially usable now, but it still has staffing-depth and reliability risks that
must be closed before it is treated as a mature multi-crew operation:

1. **Real cleaning capacity remains one bookable anchor.** The owner-authorized two-crew planning
   capacity keeps the public booking path open, but every planning reservation is still a real
   staffing obligation. This is the largest operational revenue risk.
2. **The proactive availability probe and the customer-originated recurring-plan correction are
   implemented locally but not yet in production.** Production still has no scheduled
   availability health check and still generates customer recurring occurrences against the real
   roster only.
3. **The owner alert-routing test has not been performed.** Provider acceptance and owner inbox
   receipt remain unconfirmed.
4. **Live financial proof is incomplete.** Checkout readiness is live-mode true, but no live or
   test-mode card charge, refund or gift purchase has been completed. Payment-cost recovery is
   intentionally inactive.
5. **Growth features remain gated:** Tampa is not public, Google review automation is off,
   Bing Places is pending, and the newer GA4 church/promotion events are not fully receipt-verified.
6. **Maintainability is uneven.** The operating depth is impressive, but `src/scripts/admin.ts` is
   a very large client module and the platform relies on a small number of maintainers.

**Audit recommendation:** freeze non-critical feature expansion, deploy the availability/recurring
reliability patch, complete the one controlled alert test, add real staff, and close the live
financial and search/profile gates. Continue marketing and customer delivery in parallel. Do not
activate Tampa or change pricing/payment behavior until the owner decision gates are cleared.

## 2. Scope and method

This audit used:

- repository and documentation evidence at application code `af9e6fb` plus the local, uncommitted
  reliability patch described in section 11;
- prior production verification records, including
  `docs/verification/2026-11-29-BOOKING-AVAILABILITY-INCIDENT.md`,
  `docs/verification/2026-11-26-FINAL-DEVELOPMENT-ACCEPTANCE.md` and the 2026-11-24 audits;
- focused inspection of booking, recurring scheduling, availability monitoring, communications,
  admin overview, backup and deployment paths;
- focused automated tests for the changed reliability code;
- no new broad test campaign, no production mutation, no live charge, no customer email, no
  booking, no calendar write and no database migration.

The audit does not certify pixel-perfect visual quality on every device, legal sufficiency,
accounting accuracy or security against a determined external attacker. Those require separate
owner/professional acceptance where the platform already documents that boundary.

## 3. Verified baseline

| Item | Current evidence |
| --- | --- |
| Repository branch | `production-safe` |
| Application code | `af9e6fb` in the verified production baseline; new reliability patch is local and uncommitted |
| Production branch sync | `main`, `production-safe` and their remotes were synchronized at `af9e6fb` before this patch |
| Public site | `https://sparkling-standard.com` (Cloudflare Pages, GitHub-connected) |
| Build baseline | 41 pages; `astro check` 0 errors; 2,713 validated links on the P0 closeout build |
| Unit baseline | 1,218 tests (1,217 pass, 1 pre-existing skip) at the 2026-11-27 release; P0 focused suites passed separately |
| Browser baseline | 293/293 at the 2026-11-27 release; targeted booking/admin browser suites passed for the P0 closeout |
| Production database | 70 migrations, 124 live tables, 0 foreign-key violations (last verified release) |
| Booking capacity | One real anchor crew, two planning crews, 31 available December days in the live P0 verification |
| Backup | Last verified complete encrypted archive in the 2026-11-26 acceptance run; restore-verified; R2 and OneDrive copies checked |
| Financial activity | No live charge, refund, gift purchase or production payroll disbursement has been performed |
| New local patch | Booking-health endpoint/workflow, availability probe classification, recurring planning propagation, admin alert wording, focused tests |

## 4. Subsystem assessment

Scores are an engineering/operational maturity judgment on a 1-5 scale, not a certification.
A 4 means production-credible with known bounded gaps; a 3 means usable but with material
operational or design debt.

| Subsystem | Score | Assessment | Largest remaining gap |
| --- | --- | --- | --- |
| Public website and brand | 4.5 | Premium, coherent, accessible static Astro site; owner-approved logo, honest reviews, responsive layouts and strong content architecture. | Ongoing real-photo/proof replacement; visual drift risk if not re-reviewed after changes. |
| SEO and local search | 4.0 | One owning page per query cluster, schema, sitemap/robots, Pensacola location repair, 12 live social profiles. | Bing Places pending; some local-listing work remains owner-side. |
| Estimator and pricing | 4.5 | Four engines, shared server verification, owner-editable pricing, promotions, gift/promotion separation, tax/travel/rounding rules, deterministic configuration fingerprints. | Complex rule surface needs continued test discipline; no live pricing change in this audit. |
| Lead capture and notification | 4.2 | Web3Forms + Resend + D1-backed readiness, server verification, photo attachments, attribution, owner notification formatting. | No new live delivery test in this audit; Turnstile remains optional/not configured. |
| Booking and availability | 3.5 | Real calendar reads, holds, two-crew planning capacity, recoverable outage UI, staffing-pending lifecycle, readiness probe. | One real anchor; scheduled monitoring and recurring-plan propagation are local until deployed. |
| Secure checkout and payments | 3.8 | Server-verified quotes, Stripe live readiness, failed-checkout recovery, webhook/idempotency controls, invoice payment links and receipts. | No live/test-mode card or refund proof; payment-cost recovery is inactive by owner decision. |
| Gift certificates | 3.7 | Owner-approved denominations/custom amounts, Stripe issuance, activation, redemption and private ledger are implemented. | No completed live/test purchase, refund or redemption proof in production; legal review remains owner/professional. |
| CRM and customer file | 4.2 | Unified customer/property/job/finance/document/communication views; active/archive states; review relationship. | Large monolithic client code; no full production record mutation audit in this session. |
| Jobs, calendar and dispatch | 3.8 | Job Files, crew assignment, calendar actions, staffing-pending warnings, dispatch feasibility engine. | Dispatch is analysis-only/paused; one real bookable crew; no automatic coverage guarantee. |
| Finance and invoicing | 4.3 | Commercial/residential invoices, PDFs, due terms, Stripe links, receipts, reconciliation and ownership checks. | No live financial transaction proof; tax/legal policy remains owner-controlled. |
| Recurring plans | 3.5 | Horizon generation, occurrence-level changes, pause/cancel, calendar reconciliation, rollback protection. | Customer-originated planning propagation is fixed locally only; production still uses real-roster rules. |
| Commercial accounts | 4.2 | Multi-location proposals, agreements, signed snapshots, recurring schedules, invoices and change orders. | Facility online payment remains disabled; live commercial activation was not exercised. |
| Employees and payroll | 4.3 | Profiles, onboarding, shifts, timekeeping, weighted overtime, travel/breaks, approvals, CSV, portal. | No payroll disbursement by design; operational staffing depth remains thin. |
| Documents and signing | 4.4 | Approved packet lifecycle, visual editor, signing ceremony, executed PDFs, reminders, revision impact/re-sign queue. | Final legal approval remains owner/counsel; no new signing execution in this audit. |
| Customer portal | 4.0 | Passwordless sessions, billing, documents, requests and customer-visible history. | No new portal journey was exercised in this audit. |
| Communications center | 4.0 | Department routing, templates, versions, failed-email retry/discard, backup escalation, owner/admin critical routing. | Controlled alert receipt is still unverified; provider acceptance is not inbox proof. |
| Google reviews | 3.4 | Customer-level suppression, eligible completed-job gating, branch URL/frequency controls, optional delivery worker. | Automation is off; no review invitation has been sent in production. |
| Careers | 4.2 | Pensacola-only presentation, secure application intake, private resumes, admin review and Tampa server rejection. | Tampa hiring remains unavailable until branch activation. |
| Backups and recovery | 4.3 | Scheduled database/full backups, encryption, R2 + OneDrive copies, independent download checks, isolated restore verification. | Owner must rotate the backup Worker GitHub token to a fine-grained Actions-only token. |
| Security and privacy | 4.0 | Server-enforced auth/roles, CSRF, step-up controls, private photo/document storage, consent-gated analytics, no secret leakage observed. | Optional Turnstile not configured; Google client secret storage is `plain_text` in Cloudflare; admin monolith increases review risk. |
| Accessibility | 3.8 | Documented focus/keyboard/mobile work, dialog and form improvements, responsive admin. | No full WCAG 2.2 AA audit or new cross-viewport visual pass in this session. |
| Performance | 4.0 | Static-first site, minimal client framework, optimized images and local fonts; prior mobile checks passed. | Admin client size and functions cold-start behavior should be monitored as data grows. |
| Maintainability | 3.2 | Strong separation of config/domain/admin modules and extensive documentation. | Very large `admin.ts`; many cross-cutting workflows; small-team knowledge concentration. |

**Overall product maturity: 4.0 / 5.** Commercially strong and operationally real, with material
staffing, monitoring and financial-proof gaps still open.

## 5. Silent revenue blockers and operational risks

These are the issues most likely to lose revenue without a loud application error.

| Risk | Severity | Current state | Required action |
| --- | --- | --- | --- |
| Real staffing is one anchor; planning reservations require later assignment | **P1** | Planning capacity keeps booking open, but every planning booking is staffing-pending. No automatic employee appears. | Add real bookable cleaners; use the staffing-pending queue and daily review. Do not treat planning capacity as delivered service. |
| Customer recurring plan can use planning capacity initially but future generation used real-roster rules | **P1** | Confirmed in code. Local patch passes `planningCapacity` only for plans with a customer `booking_reference` and marks future planning appointments staffing-pending. Production does not yet have this patch. | Deploy the patch; verify one production recurring plan with planning capacity in a controlled test; monitor `sync_status` and conflicts. |
| No scheduled availability health check in production | **P1** | Customer failures can alert after the configured threshold, but a quiet overnight zero-slot condition may not be detected until a customer tries. Local endpoint/workflow now probes every two hours. | Deploy the workflow, confirm `OPS_ALERT_URL`/`OPS_ALERT_TOKEN`, and send the one controlled test notification. |
| One real anchor also weakens dispatch and continuity | **P1** | Hayli is the only active/bookable lead/solo resource. Illness, leave or calendar loss removes true delivery capacity even if planning slots remain. | Recruit/activate at least one additional qualified anchor; configure dispatch eligibility and origin. |
| Owner alert routing has not been tested | **P1** | Resend routing code is configured and critical events force admin+owner, but no controlled alert email was sent in the P0 closeout. | Run exactly one authorized test through the new internal action; ask owner to acknowledge inbox receipt. |
| Payment cost recovery remains inactive | **P2** | Documented alternative is advertised-price incorporation, but no change is live. | Owner decision; do not change customer prices without approval. |
| No live/test-mode checkout, refund or gift proof | **P2** | Code and readiness are strong; real money path remains unexercised. | Owner-authorized Stripe test/live controlled transaction and refund, with ledger/receipt verification. |
| Review automation is off | **P2** | Safety gating is intentional; no review request backlog exists. | Owner decision per branch after delivery quality is stable. |
| Tampa is not publicly active | **P2** | Server-side branch readiness and careers rejection are in place; public pages remain gated. | Complete staffing/manager/calendar/timezone/pricing/review checklist before activation. |
| Bing Places pending; GA4 newer events unverified | **P2** | Google Search Console and Bing Webmaster are established; Bing Places is not. | Create/claim Bing Places; verify church/promotion events in GA4 DebugView/Realtime. |
| Facility online payment disabled | **P2** | Commercial invoicing and schedules exist; facility online payment awaits its own acceptance. | Run facility payment acceptance before enabling. |
| No recurring autopay | **P2** | Public consent/saved-payment authorization is intentionally absent. | Requires approved recurring-payment terms and a separate end-to-end test. |
| Backup Worker token rotation | **P2** | Owner action outstanding from prior acceptance. | Rotate to a fine-grained Actions-only token. |
| Admin client maintainability | **P2** | `src/scripts/admin.ts` is an extremely large monolith. | Extract bounded modules only when a concrete change requires it; add focused tests and ownership documentation. |

## 6. Defects and incomplete functionality register

### P1 - close before treating the platform as mature

1. **Recurring planning propagation** - fixed locally; not deployed. Production code still calls
   `availabilityForDate` without `planningCapacity` for recurring generation. A customer can
   reserve the first visit with a planning crew and later see future occurrences fail or remain
   unscheduled until real staff exist.
2. **Scheduled availability monitoring** - implemented locally; not deployed. Production has the
   customer-failure monitor and admin alert but no periodic independent probe.
3. **Controlled alert verification** - implemented locally; not executed. No claim of owner inbox
   receipt should be made yet.
4. **Real staffing depth** - one active/bookable anchor. Planning capacity is a booking safety
   net, not a delivery workforce.
5. **Dispatch automation** - analysis-only and paused. No automatic assignment or guaranteed
   coverage for planning-created demand.

### P2 - significant, owner-dependent or breadth-limiting

- Payment-cost recovery and price incorporation are inactive.
- No completed live/test-mode Stripe charge, refund or gift purchase.
- Tampa public activation is deferred.
- Google review automation is disabled.
- Bing Places is pending; newer GA4 event receipt is not fully proven.
- Facility online payment is disabled.
- Recurring autopay is not implemented.
- Backup Worker GitHub token rotation remains owner work.
- Google client secret is stored as `plain_text` in Cloudflare (not public, owner review pending).
- Admin client is a maintainability risk.
- Optional Turnstile, EIA fuel feed and Umami are not active.

### P3 - cosmetic, documentation and hygiene

- Some older operating documents contain mojibake or stale release references; current AGENTS and
  platform status carry superseding corrections.
- Historical local branches and duplicate master-workspace material await owner-approved cleanup.
- Optional performance/accessibility sweeps can be scheduled after reliability work.
- The formal `business.launch.productionApproved` checklist gate remains false even though the
  site is live and has been live for months; it is a formal checklist, not a deployment switch.

## 7. Owner decisions and external configuration

| Decision or dependency | State | Required owner action |
| --- | --- | --- |
| Deploy the local reliability patch and run one alert test | Local only | Authorize a production push, then confirm the test email arrived. |
| Real bookable staff | One anchor | Hire/activate at least one additional qualified cleaner; keep planning reservations assigned. |
| Payment-cost recovery | Inactive | Decide whether to incorporate processing cost into advertised pricing or leave pricing unchanged. |
| Live financial verification | Unproven | Authorize a controlled test/live payment and refund, and a gift purchase if gift sales are to be exercised. |
| Tampa launch | Gated | Complete the branch-readiness checklist and explicitly activate. |
| Review automation | Off | Decide per branch after delivery quality is stable. |
| Bing Places | Pending | Create/claim the listing and align NAP details. |
| GA4 newer events | Partially verified | Check DebugView/Realtime for church and promotion events. |
| Backup Worker token | Outstanding | Rotate to a fine-grained Actions-only token. |
| Google client secret storage | `plain_text` | Rotate only if access sharing/audit exposure requires it; calendar reauthorization follows. |
| Turnstile | Not configured | Optional; forms currently rely on honeypot/timing. |

## 8. Operational and scalability assessment

**Strengths**

- Static-first Astro site with Cloudflare Pages Functions; no CMS, no client framework, low fixed
  cost and straightforward rollback through Git.
- D1 plus R2 for transactional and private object data; one canonical database owner; migrations
  are tracked and production integrity has been clean in prior audits.
- Server-side verification of prices, holds, commitments, payments, documents and authorization.
- Encrypted backups with independent download verification and isolated restore rehearsal.
- Extensive owner-facing admin workflows rather than raw database operation.

**Constraints and risks**

- Single-region Cloudflare/D1 architecture and a very broad scope in one repository. Growth to
  multiple branches/crews increases scheduling, authorization and reporting complexity.
- In-memory rate limiting on several public endpoints is per isolate; it reduces accidental abuse
  but is not a distributed quota system. The new internal probe uses a bearer token and a D1-backed
  guard.
- The new health workflow has a two-hour cadence. That is appropriate for cost control but is not
  instant detection; customer-facing failure monitoring still supplies the fast signal.
- Alert delivery depends on Resend and Cloudflare environment configuration; provider acceptance is
  not inbox delivery proof.
- One real cleaning anchor is the binding operational constraint, not software throughput.
- The admin client's size makes every broad UI change expensive to review; targeted extraction is
  preferable to a speculative rewrite.
- No centralized observability stack (metrics/traces) beyond operational alerts, delivery records,
  audit logs and GitHub/Cloudflare logs. This is acceptable at current scale but should be revisited
  before multi-branch volume.

## 9. Prioritized roadmap

### Immediate (0-7 days)

1. Authorize deployment of the local reliability patch.
2. Run the one controlled owner/admin alert test and obtain owner acknowledgement.
3. Add/activate at least one additional real bookable cleaner and configure dispatch eligibility.
4. Review all staffing-pending bookings daily until real capacity exceeds planning demand.
5. Verify one customer-originated recurring plan in a controlled test after deployment; confirm
   future occurrences are generated with planning capacity and remain staffing-pending.

### Near term (1-4 weeks)

6. Complete a controlled Stripe test/live payment and refund, plus a gift purchase if sales are to
   be proven.
7. Owner decision on payment-cost recovery.
8. Create/claim Bing Places and verify GA4 church/promotion events.
9. Decide whether to enable review automation; keep it off until delivery quality is stable.
10. Rotate the backup Worker GitHub token.
11. Schedule a focused accessibility and mobile visual sweep after reliability deployment.

### Next (1-3 months)

12. Complete the Tampa readiness checklist and activate only when staffing, manager, calendar,
    timezone, services, origin, travel limit, review URL and GBP are genuinely ready.
13. Run facility online-payment acceptance before enabling it.
14. Decide on recurring autopay with approved terms and a separate security review.
15. Extract one or two bounded modules from the admin monolith where a concrete change benefits
    from it; avoid a speculative rewrite.
16. Reassess observability, rate limiting and dispatch automation as real staff volume grows.

### Ongoing

17. Keep Workspace billing active so Google Calendar authorization remains valid.
18. Keep the encrypted backup schedule and restore rehearsals running.
19. Review public facts/PENDING claims and social UTM placements after any marketing change.
20. Do not activate promotions, pricing changes, Tampa, reviews or payment behavior without the
    documented owner gates.

## 10. Freeze recommendation

**Recommendation: controlled freeze on non-critical feature expansion; allow reliability and
owner-approved operational fixes.**

The platform is live and commercially usable, but the combination of one real anchor, a local-only
monitoring patch, a local-only recurring-plan correction and unverified alert routing is enough to
justify pausing new feature work. The freeze should not block:

- deployment and verification of the reliability patch;
- adding real staff and assigning planning reservations;
- the one controlled alert test;
- owner-approved financial, search-profile and review decisions;
- critical security, privacy, backup or customer-impacting fixes.

Exit criteria for lifting the freeze:

1. Reliability patch deployed and verified in production.
2. Alert test accepted by the provider and acknowledged by the owner.
3. At least two real bookable anchors, or an explicit owner decision to operate with planning
   reservations and a documented staffing plan.
4. No unresolved P1 findings in this register.
5. A controlled financial verification plan approved or explicitly deferred.

## 11. Local reliability patch and verification evidence

The local patch adds:

- `functions/api/internal/booking-health.ts` - token-authenticated scheduled probe; one fixed
  public Pensacola point, two days ahead, planning-capacity true; classifies healthy, capacity-full
  and degraded; records the existing `booking_availability` alert; resolves after recovery; uses a
  D1-backed probe guard; records a `monitor_endpoint_failure` incident when the workflow cannot get
  a valid authenticated probe response; sends the controlled test notification on explicit request.
- `.github/workflows/booking-health.yml` - every two hours plus manual dispatch; one probe request;
  captures HTTP/auth/timeout/JSON failures; attempts a fallback endpoint-failure incident when the
  endpoint is reachable; optional single test-notification request; no booking, hold, calendar
  write, charge or customer email.
- `src/lib/booking/availability-monitor.ts` - probe classification, immediate scheduled-probe
  alerting, six-hour probe notification dedupe, recovery reuse and added `travel_unavailable`
  category.
- `src/lib/admin/recurring-schedule.ts` - customer-originated recurring plans carry planning
  capacity into future generation; planning appointments are written staffing-pending; owner-created
  plans retain real-roster behavior.
- `functions/api/admin/overview.ts` - alert wording distinguishes a scheduled probe from customer
  failures.

Local verification performed:

- Focused unit tests: **23 passed, 0 failed** across availability monitoring, endpoint auth/probe/
  monitor-failure reporting, test-notification behavior and recurring lifecycle.
- `npm run check`: **0 errors** (11 pre-existing hints in `admin.ts`).
- `npm run build`: **41 pages**, integrity gate and estimator configuration validation passed.
- `npm run validate`: **2,713 internal links across 41 pages**, SEO, homepage copy,
  marketing/QR, GTM artifacts and checklist-leak checks passed.
- No live email, charge, refund, booking, hold, calendar write, migration or customer mutation was
  performed.
- The controlled production alert test remains **pending deployment authorization**; provider
  acceptance and owner inbox receipt must not be claimed before it is run.

This audit does not replace a full regression suite or production deployment verification. The
pre-deployment baseline remains the verified `af9e6fb` release; the local patch is additional work
awaiting owner authorization.
