# Mobile Administration Interface Overhaul — 2026-12-27

**Application release source:** `f9507405b10da704abd975eccce37871c094edfe` (`f950740`, includes `fce0014` mobile overhaul and `2c77c91` Cloudflare Pages Node fix) on `production-safe` and `main`  
**Production deployment:** Git-triggered Cloudflare Pages deployment `caf2876d-e011-4c06-95d0-0a3e55e9449f` (`main`, source `f950740`); earlier verified deployments `6e022cf9-2761-4839-8438-8509a7887e7c` (`2c77c91`) and `d6e5e143-2cb6-4f8b-bf0e-4fa726d5d589` (`fce0014`)  
**Baseline:** Tampa Bay multi-location release `5f655f0` / deployment `1ca957ee-434a-40cb-8ae5-5ae3d592ca82`  
**Database change:** none (remains 92 migrations / 153 tables, 0 foreign-key violations)

## Objective

Make the administrative console genuinely operable on phones and tablets without changing the approved desktop design direction, branding, permissions, business logic or data. Audit every administrative destination and secondary workspace with populated synthetic records, correct layout/interaction defects, add regression coverage, and integrate the correction into the current Tampa Bay production release.

## Audit method and coverage

- Populated mock-backed Chromium sessions using realistic long names, company names, addresses and unit lines, long references and Stripe identifiers, multiple appointments/invoices/documents/notes/payments, long service/document titles, and full forms.
- Viewports: **320, 360, 375, 390, 414, 430, 768, 1024, 1280 and 1440 px** (plus portrait layouts at mobile heights).
- Primary destinations audited: Today, Customers, Restrictions, Leads & Inquiries/Sales Pipeline, Quick Estimate, Commercial Accounts, Reviews, Promotions, Address Reviews, Calendar & Requests, Recurring Plans, New Booking, Dispatch & Coverage, Jobs & Team, Invoices & Payments, Gift Certificates, Employees & Payroll, Timekeeping, Careers/Recruitment, Documents & Agreements, Reports, Pricing & Estimator Control, Branches & Launch, Communications & Notifications, Data & Storage, Settings & Audit.
- Secondary workspaces audited: Customer 360 all eight tabs (Overview, Activity, Schedule & Plans, Jobs, Billing & Payments, Documents, Properties, Notes & Files), customer create/edit forms, customer action menus and archive confirmation dialog, document tabs (Overview, Send for Signature, Signing Requests, Document Library, Packets, Versions & Updates, Settings), signing request detail, invoice detail, job file/detail dialog, dispatch tabs (Board, Team Schedule, Coverage & Conflicts, Settings, History), pipeline opportunity drawer, notifications panel, branch controls/readiness, review/preview controls, created/action menus.
- Cross-browser mobile admin navigation/customer workflow verified in **Firefox** and **WebKit** (in addition to Chromium).
- Before/after screenshot pairs for representative screens are preserved at `C:\Users\thoma\Downloads\Sparkling-Standard-Tampa-Bay-Launch-2026-12-27\mobile-admin-screenshots\`.

## Defects found and corrected

1. **Table cards overlapped following content on phones (P0).** A late base rule re-applied `max-height: 36rem` after the mobile table-card rules, while the table body could not expand. Customer, invoice, employee, document and other record lists overflowed their bounded parent and collided with pagination and subsequent cards. Final mobile overrides now remove the max-height, normalize the wrapper and keep pagination in normal flow.
2. **Long record values clipped/blew out cards.** Long names, emails, addresses, Stripe session references and document titles exceeded table cells and other containers. Mobile cells, definition lists, cards, dialogs, buttons and form fields now allow safe wrapping with `min-width: 0` and `overflow-wrap: anywhere`; status pills remain content-width.
3. **Document tabs clipped off-screen.** The seven-section tab strip required hidden horizontal scrolling. Tabs now wrap into readable rows, and the six overview cards use a compact two-column mobile grid.
4. **Job actions overflowed cards.** Long employee/option labels stretched selects beyond the viewport. Job action fields now stack full-width within the card and headers wrap.
5. **Checkboxes became giant form elements (found on mobile and 1024px tablet).** Generic form-input padding and grid-label stretching made checkboxes up to ~157px wide, causing branch/readiness overflow. Checkbox/radio sizing is now compact (24px touch assistive boxes with 44px label rows on phones) and `.admin-check` labels flex correctly; the 1024px branch settings overflow is eliminated.
6. **Touch targets and iOS zoom.** Phone buttons and controls are at least 44px high; inputs, selects and textareas use 16px text on mobile; topbar menu, bell and Create actions meet touch sizing; table checkboxes remain 24px.
7. **Off-screen action menus.** Customer/action/header `details` menus now render as in-flow panels on phones, remain inside the viewport and retain all actions.
8. **Dialogs and drawers.** Confirmation, calendar reschedule, job detail, charge-card and packet-preview dialogs stay within the phone viewport; complex packet-preview, charge-card and pipeline-drawer flows use full-screen mobile layouts with safe scrolling and stacked action buttons. Close actions remain tappable and no longer wrap into fragments.
9. **Dense forms and filters.** Branch toolbar selector is full-width and tappable; approved ZIPs use a bounded scroll panel; timekeeping staff/account forms stack in one column; document editor padding/font is adapted for phone editing; pricing branch selector is styled; financial/report/gift KPI grids compact on wider phones.
10. **Dispatch team roster refresh.** The Team card under Dispatch & Coverage now loads its staff roster directly from the dispatch dashboard response (including employee email) instead of waiting for the Jobs view to populate it. The Add team member form and Lead/Solo/Helper qualification + Bookable controls are available immediately in the Team Schedule tab.
11. **Desktop preservation.** Responsive fixes live in clearly scoped final mobile rules plus the compact checkbox correction. Desktop table presentation (`display: table`), sidebar rail width, and all existing desktop workflows remain verified at 1024/1280/1440px.

## Validation evidence

| Check | Actual result |
| --- | --- |
| `npm run check` | **0 errors, 0 warnings** (213 pre-existing hints) |
| `npm run build` / `npm run verify` | **45 pages**, 37 unique titles, **2,854 internal links resolve**, SEO/marketing/QR/GTM/checklist gates pass |
| `npm test` | **1,414 tests; 1,413 pass, 1 pre-existing skip, 0 fail** |
| `npm run test:browser` | **323/323 pass** (including 7 new mobile overhaul suites) |
| Cross-browser (`tests/browser/cross-browser.test.mjs`) | **2/2 pass** (Firefox + WebKit; includes mobile admin drawer, customer cards and Customer 360 overflow assertions) |
| `npm run migrations:rehearse` | PASS — 81 baseline + 11 pending = **92 migrations**, 39/39 checks |
| `npm run integrity` / `npm run audit:facts` | source integrity passed; no unsupported factual claims |
| Mobile audit new test | All 26 destinations/workspaces clean at 390px; dense views clean at 320/360/375/390/414/430/768/1024/1280/1440; populated tabs/dialogs/forms pass; zero page/section overflow and zero out-of-viewport controls in test fixture |

New regression test file: `tests/browser/admin-mobile-overhaul.test.mjs` covers:
- every destination and secondary workspace at 390px with populated records;
- dense screens across 320–430px widths and touch/input ergonomics;
- 768/1024/desktop preservation including desktop table display and sidebar rail;
- all eight Customer 360 tabs, action menu, archive confirm dialog, edit form single-column stacking, and mobile customer creation submission;
- document tabs, signing-request detail, invoice detail, job detail dialog, dispatch tabs and compact mobile checkbox behavior;
- calendar reschedule dialog and further full-screen billing charge dialog;
- manual-review actions, branch selector, branch ZIP scroller and secondary estimator/recurring/gift screens;
- create menu and notifications panel viewport containment.

## Production verification

- Direct Wrangler upload after the Git-triggered build failed at the Cloudflare Pages stage (platform failure `bac73677-4609-4caf-b0b2-e52e0974b49f`) produced active Production deployment **`d6e5e143-2cb6-4f8b-bf0e-4fa726d5d589`** from source `fce0014`.
- Live `/admin/` returns 200 with no console errors and zero horizontal overflow at 320px, 390px and 1440px. Live mobile login/control metrics: 46px submit button height and 16px input font at 320/390px.
- Production `admin.B80HZ80o.css` matches the locally validated build byte-for-byte (SHA-256 `0383143ece99f69b907caa20e7efdf15d5357762d4c5a93f0836a16f10ad54c2`).
- No database mutation, message, charge, booking, calendar event or customer record was created by this release.

## Residual notes

- Authenticated production business workflows were not executed against the live owner account; they were verified using populated mock-backed browser tests (no secrets or real customer data in test fixtures). The live production check covered the login/admin shell, CSS asset identity and responsive gate.
- **Cloudflare Git deployment root cause fixed (`2c77c91`).** Cloudflare Pages build logs showed `.node-version` pinned `22.16.0` while Astro `7.5.3` requires Node `>=22.23.4`, causing `Node.js v22.16.0 is not supported by Astro!`. `.node-version`, `package.json` engines, `package-lock.json` root metadata and deployment/operations docs now require `22.23.4`. The next `main` push built using `nodejs@22.23.4` and deployed successfully through Git integration (`6e022cf9-2761-4839-8438-8509a7887e7c` from `2c77c91`) without manual upload. The team roster fix `f950740` then deployed automatically as `caf2876d-e011-4c06-95d0-0a3e55e9449f`. Production stayed healthy throughout.
- Verified viewport coverage is Chromium plus mobile-admin shell/workflow checks in Firefox and WebKit; physical-device testing is not claimed.
