# Admin and customer-data foundation

**Status:** implemented and verified locally; **not provisioned or activated in production**.

**Scope:** Sparkling Standard Cleaning Co. only. Pensacola is the active branch; a future Tampa Bay
branch belongs to the same cleaning business. Multi-business, holding-company, unrelated-industry and
cross-company infrastructure is explicitly out of scope.

## Database

- `migrations/0001_operational_foundation.sql` defines 44 cleaning-company tables: branches,
  administrators, sessions/audit, customers, contacts, properties, leads, estimates, recurring plans,
  booking requests/holds, appointments, resources, calendar links, job checklists/media,
  invoices/payments/refunds/credits, saved payment methods/consents, gift certificates/transactions,
  agreements, communications, outbox events and reconciliation. All money is stored as integer cents.
- `0002` adds durable rate limits, lead idempotency and the Pensacola/Tampa branch and role seeds.
- `0003` adds session revocation and MFA fields.
- `0004` adds branch scope to booking requests and gift certificates.
- `0005` adds MFA challenges/recovery codes, administrator invitations/password resets, settings and
  durable lead-delivery attempt/error fields.
- `0006` seeds the service catalog and the canonical `lead.write` permission.
- `0007` removes customer-profile access from the cleaner role; cleaners receive job and booking
  access only.
- `wrangler.local.toml` is committed for local-only D1 work. It contains no production ID or secret.

## Implemented administration

### Authentication and accounts

- Owner-only first-run enrollment with a server-side setup code and constant-time comparison.
- PBKDF2-SHA-256 passwords, D1 sessions with hashed tokens, expiry, revocation, CSRF and durable
  IP/identity rate limits.
- TOTP MFA enrollment, challenge-based login, one-time recovery codes and MFA audit records. MFA
  secrets are AES-GCM encrypted with MFA_ENCRYPTION_KEY and are never returned after enrollment.
  Setup fails closed when the key is missing.
- Owner-issued, single-use administrator invitation links; invite acceptance creates the canonical
  `manager`, `finance` or `cleaner` role with optional branch scope.
- Owner-issued, single-use password-reset links that revoke all existing sessions when completed.
- Administrator enable/disable, session revocation, last-owner protection, audit history and
  permission-aware navigation.
- Server-side permissions remain authoritative. Hiding a UI control is never treated as security.

### Customer documents and signatures

- The existing service-agreement catalog remains draft/legal-review-required and is **not** presented
  as approved contract text.
- A technical e-signature and tamper-evident record system is implemented for the owner-directed
  payment-method authorization: customer, service, property, expected/maximum amount, after-service
  timing, applicable Terms version, electronic-signature consent, typed signature, UTC timestamp,
  signer evidence and SHA-256 content hash.
- Authorizations are single-use signing links with expiry. Admin users can create the link from the
  customer record and review the signed text, hash and status.
- Payment authorization records are required before saved-card setup and off-session charging. A
  saved card alone never authorizes a charge; amount/property/service scope is enforced server-side.
- Service agreements remain awaiting owner-approved final wording and legal review. No draft
  agreement was published or converted into a signed contract.
### Customers and leads

- Customer search, filters, profiles, multiple properties, notes, contact updates, estimate history,
  booking history and invoice history.
- Private customer notes are withheld from finance and cleaner roles; cleaners no longer receive
  customer CRM access.
- Lead inbox with status, search, payload inspection, delivery status/attempts, and retry of a failed
  owner notification through the existing Web3Forms path.
- When `DB` is bound, `/api/lead` now fails the submission before notification if durable persistence
  fails. Without `DB`, the existing notification path remains the fallback until production D1 is
  provisioned.
- Reservation submissions are mirrored into D1 booking requests/holds idempotently.

### Scheduling and operations

- Reservation confirmation/decline is routed through the existing authoritative /api/booking-admin  Google Calendar/resource engine. D1 writes happen only after calendar confirmation, the event ID is
  linked in calendar_links, and failures surface without creating a D1 appointment. Legacy
  booking-admin remains authoritative until reconciliation and owner cutover.
- D1 scheduling conflict checks and team-member overlap prevention.
- Recurring-plan creation/status/pricing with next-visit dates.
- Team-member records, job assignment and crew-size reconciliation.
- Job status tracking and a standard residential checklist with item completion/history.

### Finance

- Invoice creation with integer-cent lines, totals, balances and status.
- Manual cash/check/external payment recording with durable idempotency keys.
- Manual refund records and customer credits/credit applications data.
- Gated Stripe invoice Checkout payment links and Stripe refund execution. Both require explicit server
  environment gates and finance permission; Stripe refunds also require password step-up.
- Verified Stripe webhook reconciliation records an invoice payment exactly once, updates invoice
  balances/status and clears the stale payment link.
- Branch-scoped financial summary, balances and reporting.
- **Customer Billing & Payments workspace (migration 0078, additive, not applied to production):**
  the Customer File shows the billing profile and financial party, multiple saved cards (brand,
  masked last four digits, expiration, billing name, default status, active/expired/removed status),
  structured one-time and recurring authorizations (scope, maximum, timing, expiry, revocation and
  consumption history), signed document packets, outstanding invoices, recent payments, automatic
  payment readiness and the automatic-payment ON/OFF control. Cards are added only through the
  Stripe hosted setup flow; raw card data/CVV is never accepted or stored. Adding or changing a
  default card never authorizes a charge. Removing a card preserves historical payments, receipts
  and audit evidence.
- **Manual Charge card:** preview-then-confirm authorized one-time card charge using an active
  saved card and active structured authorization, either against an existing invoice's
  authoritative remaining balance or as a new custom-amount itemized invoice (service, description,
  optional tax line, property/appointment, service date). Preview is server-calculated; confirmation
  requires finance write permission, CSRF, password reauthentication and MFA step-up where
  applicable. Idempotent charge requests prevent duplicate invoices/charges. Provider outcomes
  (succeeded, processing, requires action, declined, failed, uncertain) are recorded accurately;
  uncertain outcomes must be reconciled before another charge.
- **Manual vs automatic:** disabling automatic payments blocks only system-initiated automatic
  collection; separately authorized manual card charges and manual invoice payments remain
  available. Enabling automatic payments requires a verified recurring authorization and linked
  saved card and records the preference only (no charge, collection or subscription).
- **Not activated:** no automatic collection trigger/worker/cron exists; recurring authorization
  terms and collection timing require owner approval before activation. Saved-card setup,
  off-session execution and live card transactions remain gated by
  `ADMIN_STRIPE_SAVED_CARDS_ENABLED`, `ADMIN_STRIPE_OFF_SESSION_ENABLED`,
`ADMIN_STRIPE_AUTOMATIC_COLLECTION_ENABLED`, approved customer-consent
  wording, owner authorization and live-mode testing.

### Gifts, reports and settings

- Unified gift-certificate summary and certificate list read directly from the existing private R2
  gift ledger; Finance -> Gift Certificates (`/admin/?view=gift`) is the owner interface for details,
  resend, redemption, Stripe refund and void. The standalone `/gift-admin/` route redirects to Finance.
- Reports for customers, leads, jobs, recurring plans, invoices, collected payments, payment mix,
  monthly revenue and gift activity.
- scripts/admin/reconcile-r2-ledgers.mjs converts exported R2 gift and booking-request JSON into
  reviewable, idempotent D1 SQL. It never connects to production and does not include payment-ledger
  or customer backfill.
- Administrative settings API, owner/administrator records, sessions and audit viewer.

## Security boundaries

- Every `/api/admin/*` endpoint derives the actor server-side and enforces permissions; branch scope
  is applied to customer, lead, booking, job, invoice, payment and gift reads.
- `/admin/*` and `/api/admin/*` are `no-store`, noindex and excluded from the sitemap.
- The admin page carries `noindex, nofollow`; validation checks the built page and headers.
- No production D1, R2 reconciliation cutover, customer backfill or live financial action has been
  performed.
- Existing R2 ledgers, Stripe, Google Calendar, booking, gift and customer confirmation systems remain
  in place and are not deleted or rewritten.

## Environment and secret names

Required for the full local admin runtime:

- `DB` — Cloudflare D1 binding.
- `ADMIN_SETUP_CODE` — one-time first-owner enrollment.
- `MFA_ENCRYPTION_KEY` — at least 32 characters; encrypts TOTP secrets at rest.

Required for connected integrations:

- `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `PUBLIC_SITE_URL` — invitation/reset email.
- `BOOKING_OWNER_TOKEN` plus `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`,
  `GOOGLE_CALENDAR_ID` — authoritative calendar confirmation.
- `PAYMENT_LEDGER` or `PHOTOS_BUCKET` — existing booking/gift R2 storage.
- `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `ADMIN_STRIPE_BILLING_ENABLED`,
  `ADMIN_STRIPE_REFUNDS_ENABLED` — invoice payment links and Stripe refunds. Both flags must remain
  unset/false until the owner authorizes test/live activation.
- `PUBLIC_SITE_URL` — Stripe return URLs and owner-facing links.

Never commit these values. Production values belong in Cloudflare secrets.
## Local development

```powershell
npx wrangler d1 migrations apply sparkling-standard-local --local --config wrangler.local.toml
npm run build
Copy-Item wrangler.local.toml wrangler.toml
npx wrangler pages dev dist --port 8790 --binding ADMIN_SETUP_CODE=<local-setup-code> --binding MFA_ENCRYPTION_KEY=<32-plus-character-local-key>
Remove-Item wrangler.toml
```

`wrangler pages dev` reads only `wrangler.toml`; remove the temporary copy afterward. Local state lives
in the git-ignored `.wrangler/` directory. Never commit `.wrangler/`, a runtime database or exported
customer data.

## Verified locally

- **15 focused admin tests** cover migrations, schema/FK integrity, enrollment, login, sessions,
  expiry, CSRF, MFA challenge/recovery, invitations, password reset, RBAC, branch isolation, customer
  CRUD, properties, notes, lead persistence, delivery retry, scheduling conflicts, crew assignment,
  checklists, invoice/payment/refund/credit reconciliation, payment idempotency, encrypted MFA,
  Stripe invoice links, webhook-style reconciliation, signed payment authorization, saved-card setup
  and off-session charging.
- Full unit suite: **689 tests, 688 passed, 1 pre-existing print-output skip, 0 failed**.
- Browser regression: **171 passed, 0 failed**.
- `npm run check`: 0 diagnostics. Build, validation and smoke pass.
- Desktop and 390 px mobile admin screenshots verified; no page overflow and role-aware controls.
- Local D1 export restored **53 tables, 10 migrations, 2 synthetic administrators and the signed
  test authorization** into a clean SQLite database with no foreign-key violations.

## Not implemented / not activated

- Live activation of saved-card setup or off-session charging; both code paths are gated and have not
  been exercised against Stripe test mode.
- Unified Stripe gift refunds and gift resend; the existing authorized register remains separate.
- Email delivery logs/retry queue; Resend delivery failures return the one-time link for copy.
- Historical R2-to-D1 customer/lead/payment backfill and financial reconciliation of Stripe/R2
  checkouts. Gift and booking-request exports can already be converted with the safe SQL generator.
- Live activation of invoice payment links/refunds (code exists behind disabled server gates).
- Production D1 provisioning, `DB` binding, staging migration, customer backfill and cutover.
- Production Google Calendar synchronization for newly unified D1 confirmations; the existing
  `/api/booking-admin` flow remains authoritative.
- Operational settings screens beyond the owner/security/audit surface.
- Independent production backup/restore drill and Cloudflare Time Travel verification.

## Next safe steps

1. Extend the R2 converter to payment/customer reconciliation after exported ledger mapping is
   approved; keep production writes owner-gated.
2. Add production staging D1 only after owner approval; apply migrations and shadow-write before
   cutover.
3. Integrate D1 confirmations with the existing Google Calendar/resource engine before treating D1
   appointments as operationally authoritative.
4. Activate the gated Stripe invoice-link/refund code only after owner test-mode approval; add
   saved-card consent wording and off-session workflows separately.
5. Run independent production exports and a verified restore drill.
