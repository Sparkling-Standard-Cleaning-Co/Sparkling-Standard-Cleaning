# Production Activation — 2026-12-27

**Repository:** `C:\Users\thoma\Documents\Sparkling-Standard-Master\01-Website-Repository`
**Branch:** `production-safe` → `main`
**Starting production source:** `5156a97` (Cloudflare Pages production deployment `2f2e495b-d34f-4985-b63b-6e97911e0de6`, production D1 at 81 migrations)
**Application release commit:** `2dae0fdd6066e795ed2ec409ff15ccf05d9f79a9` (`2dae0fd`)
**Application release deployment:** `c6c10a73-6a84-4728-a8ed-5094f97fb6ae` (Production, branch `main`, source `2dae0fd`, `https://c6c10a73.sparkling-standard-cleaning.pages.dev`)
**Follow-up docs/CI commit deployment:** `8c42cabb-a080-41e5-a5b2-750737ed75e9` (Production, branch `main`, source `d065f2e`, automatic Cloudflare Git integration deployment; built admin asset unchanged from validated application source)
**Production D1:** `82af5623-e4a0-48c5-b5da-b3aea5e84105` — **91 migrations**, **152 tables**, zero foreign-key violations.

## Release scope delivered

1. **Production payment capabilities enabled**
   - Added production Cloudflare Pages secrets:
     - `PORTAL_BILLING_ENABLED=true`
     - `ADMIN_STRIPE_PORTAL_ENABLED=true`
     - `ADMIN_STRIPE_REFUNDS_ENABLED=true`
   - Existing production gates retained unchanged: `ADMIN_STRIPE_BILLING_ENABLED`, `ADMIN_STRIPE_SAVED_CARDS_ENABLED`, `ADMIN_STRIPE_OFF_SESSION_ENABLED`, `ADMIN_STRIPE_AUTOMATIC_COLLECTION_ENABLED`, `RECURRING_WORKER_ENABLED=true`.
   - Live `/api/estimate-checkout` reports `enabled:true`, `mode:"live"`, all seven Stripe/ledger/notification checks true.
   - No live charge, refund, saved-card enrollment, booking or customer message was created by this release.

2. **Commercial checkout investigation**
   - `COMMERCIAL_CHECKOUT_ACTIVATED` remains **false by intentional owner policy**, not an accidental deployment restriction.
   - Evidence: `src/config/estimators/commercial.ts` sets `facilityOnlinePaymentEnabled: false`; `functions/api/estimate-checkout.ts` rejects `facility_estimate` checkout server-side even if the variable is true; public facility forms are proposal-request flow only; `docs/operations/ESTIMATE-PAYMENTS.md` and `docs/operations/ESTIMATOR-ENGINES.md` record the owner decision (2026-12-02).
   - Commercial payments use the supported proposal → signed agreement → owner-issued invoice payment-link workflow. Setting the legacy flag would not enable public commercial checkout and should not be used.
   - Admin readiness now reports this policy and the new portal/refund gates without exposing secret values.

3. **Gift administration consolidated and legacy UI retired**
   - Added refund and resend-email parity to `/api/admin/gifts` with finance permission, CSRF, password step-up for financial mutations, Stripe idempotency, ledger adjustment, and audit.
   - Admin Finance → Gift Certificates now shows Details, Resend email, Redeem, Refund via Stripe (unused active certificates only) and Void, with status/error feedback and redemption/adjustment history.
   - `/gift-admin/` is now a noindex redirect/notice pointing to `/admin/?view=gift`; the old standalone password/setup interface is gone. Administrator reset/change email links now point to `/admin/`.
   - Removed obsolete production secrets `ADMIN_SETUP_CODE`, `GIFT_ADMIN_SETUP_CODE` and `STRIPE_TEST_SECRET` after confirming production has an active administrator account (`admin_users` count = 1). No production admin or password state was changed.

4. **Manual review-request workflow operational while automation stays off**
   - Three owner-selectable approved neutral templates: Standard thank-you request, Short feedback request, Post-service follow-up.
   - Preview and send endpoints validate template keys fail-closed to the standard template, require completed non-test service and branch review URL, and preserve duplicate/frequency/suppression controls.
   - Manual send works with branch automation disabled; automatic review sending remains off (`review_requests_enabled = 0`). Send is audited with template key and result.
   - No real review invitation was sent during release verification.

5. **Retention governance controls**
   - Owners can explicitly approve/activate, retire or return a retention policy to draft; approval records actor and timestamp with audit.
   - Policies remain metadata/intent only (no record deletion or anonymization); all 10 seeded proposals remain draft and `automatic_cleanup` remains disabled by default.
   - Legal hold creation/release continues to require owner step-up and audit.

6. **Readiness truth and deferred services**
   - Settings readiness reports portal billing, admin Stripe portal and admin refund gates, and explains commercial checkout policy.
   - Encrypted property-access vault and Turnstile are presented as owner-deferred integrations, not required production blockers. Vault operations still fail closed without a key; ordinary operations do not require it.

## Validation evidence

| Gate | Result |
| --- | --- |
| `npm run check` | 0 errors, 0 warnings, 213 pre-existing hints (435 files) |
| `npm run build` | 45 pages built; prebuild integrity/config validate passed |
| `npm run validate` | passed (2,847 internal links, SEO 45 pages / 37 unique titles, registry/QR/GTM/checklist checks) |
| `npm test` | **1,404 tests: 1,403 pass, 1 pre-existing skip, 0 fail** |
| `npm run test:browser` (Chromium + Firefox + WebKit) | **316/316 pass** |
| Focused browser suites (gift/reviews/admin operations) | **10/10 pass** |
| `npm audit --audit-level=high` | 0 vulnerabilities |
| `npm run migrations:rehearse` | PASS — 81 baseline + 10 pending = 91; 39/39 checks |
| `npm run perf:budget` | PASS — 9 checks across 45 pages; no inline executable scripts |
| `npm run smoke` | passed 21 pages |
| New unit coverage | `admin-gifts.test.ts` (3), `admin-reviews-api.test.ts` (2), `review-templates.test.ts` (2), retention approval test (1) |

CI note: initial production-safe `validate` run (`52051816114`) passed validate and cross-browser jobs; its Chromium browser job failed only because `test:browser` also runs the Firefox/WebKit cross-browser file without those browsers installed. Workflow corrected to exclude `cross-browser.test.mjs` from the Chromium job (the dedicated cross-browser job installs Firefox/WebKit and runs it). On the follow-up `main` run (`52053244217`), validate and cross-browser passed and the Chromium job passed 313/314 with one test-timing flake in `admin-pipeline.test.mjs`; that test now polls for the mocked POST instead of an immediate no-op wait, and the focused test passes locally. No application runtime code was changed by the CI/test correction.

## Fresh encrypted backup before migrations

- Workflow: `Encrypted off-site backup` run **`52051744461`**, `main`, 2026-12-27T03:38:25Z, **success** (all 20 steps succeeded).
- Archive: `sparkling-standard-backup-2026-12-27T03-39-45-complete.ssbk`
- Size: 15,189,971 bytes; files: 291
- SHA-256: `e47c076cac25f97d2acf93110536357ce8188c7bc0a453faa811d5278b0739e8`
- R2 verified: true; OneDrive verified: true; isolated restore passed: true.
- Restored database: integrity ok, 141 tables, 81 migrations.
- Production `backup_runs` records `github-backup-52051744461` success at `2026-12-27T03:40:01.123Z`.

## Production migration

- Pushed updated `production-safe` commit `2dae0fd` **before** dispatching migrations so the workflow checked out the correct migration source.
- Workflow: `Apply production D1 migrations` run **`52052059007`**, `production-safe`, `2dae0fd`, 2026-12-27T03:41:34Z, **success** (all steps succeeded).
- Verified production D1 after migration:
  - Migrations: **91** (all 10 pending `0082`–`0091` applied).
  - Tables: **152**.
  - `PRAGMA foreign_key_check`: empty (0 violations).
  - Business counts unchanged: customers 20, properties 22, appointments 36, invoices 5, payments 4, signing requests 16.

## Deployment and live verification

- Fast-forward pushed `production-safe` to `main` at `2dae0fd` (`5156a97..2dae0fd`).
- Git-triggered production deployment `a917ff9e-dc5f-4a45-8ea3-cc58e69a594c` failed on the Cloudflare Pages build stage; the locally validated build was uploaded directly with Wrangler to the connected `main` production branch, producing application release production deployment `c6c10a73-6a84-4728-a8ed-5094f97fb6ae`.
- The subsequent documentation/CI follow-up commit `d065f2e` deployed automatically through the Git integration as Production deployment `8c42cabb-a080-41e5-a5b2-750737ed75e9`; live checks below were repeated successfully against that build.
- Live checks against `https://sparkling-standard.com`:
  - `/` → 200.
  - `/gift-admin/` → 200 noindex redirect/notice to `/admin/?view=gift`; legacy login/dashboard/token controls absent.
  - `/admin/` → 200; contains approved review-template selector; no legacy `/gift-admin/` links.
  - Admin asset served `/_astro/index.astro_astro_type_script_index_0_lang.Br7A5lNp.js`; live SHA-256 exactly matched local built asset `1fd2e8204593aa1a498d6e4f08d3512fb26b0014597d97813565c98ead0f723f`.
  - `/api/admin/auth` → 200 `configured:true`, `setupRequired:false`, `authenticated:false`.
  - `/api/estimate-checkout` → 200 `enabled:true`, `mode:"live"`, `facilityEnabled:false`, all checks true.
  - `/api/lead-readiness` → 200 `ready:true` with Turnstile absent/deferred.
  - Unauthenticated `/api/admin/gifts`, `/api/admin/reviews`, `/api/admin/storage`, `/api/portal/data`, `/api/gift-admin` → all 401.
- Production Pages secrets list confirms the three new payment flags present and stale setup/test secrets absent.

## Explicitly deferred / not performed

- Live payment acceptance charge, refund, saved-card enrollment and customer portal session were not executed; owner will perform first live transaction when ready.
- Encrypted access vault activation (`PROPERTY_ACCESS_VAULT_KEY`), historical credential cleanup and external recovery-key escrow/clean-machine restore remain owner-deferred.
- Turnstile keys remain deferred.
- Automatic review sending remains off; no review invitations were sent.
- Retention proposals were not activated by default and no records were deleted/anonymized.
- Tampa Bay remains `setup` / inactive with public booking, pricing and payments disabled; see `docs/operations/TAMPA-BAY-READINESS-ASSESSMENT-2026-12-27.md`.
