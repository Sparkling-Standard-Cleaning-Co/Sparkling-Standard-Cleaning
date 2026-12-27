# Gift certificates — offer, payment, fulfillment and accounting

Gift certificates are a **prepaid value toward cleaning services**. They are not a promise that a
fixed amount covers a complete cleaning; the service, scope and price are confirmed with the
recipient exactly as for any customer. The public configuration lives in
`src/config/gift-certificates.ts`.

> **2026-12-27 owner administration consolidated:** The standalone `/gift-admin/` password/setup interface is retired and redirects to Finance at `/admin/?view=gift`. Administrator sign-in and recovery use the canonical `/admin/` account flow. `/api/admin/gifts` provides owner-authenticated inventory, lookup/details, resend, redemption, Stripe refund and void with finance permission, CSRF, password/MFA step-up, audit and idempotent Stripe/ledger safeguards. Production secrets `ADMIN_SETUP_CODE`, `GIFT_ADMIN_SETUP_CODE` and `STRIPE_TEST_SECRET` were removed. See `docs/verification/2026-12-27-PRODUCTION-ACTIVATION.md`.

**Current public state: sales are ENABLED (owner directive 2026-10-29).** The public page sells
the approved denominations and custom amounts through Stripe-hosted Checkout. The webhook issues
and emails the certificate only after verified payment. A live purchase has not yet been run.

**2026-11-11 gift promotions:** the purchase form accepts an optional promo code. Codes must be
created in the owner Promotions & Discounts table with scope `gift` or `both`; cleaning promotions
(including THANKS75, SPARKLE15 and SPARKLE100) are rejected by the server. A valid gift promotion
reduces only the amount charged at checkout. The certificate face value remains the full selected
amount, the recipient receives that full value, the discount is recorded in the gift ledger, and
the promotion redemption is reserved at checkout, redeemed on the paid webhook and released on
failure or session expiry. Migration `0034` provides the scope column.

**2026-10-28 policy update (`2026-10-28.terms.v2`):** the public terms state that a purchased certificate does not expire
and carries no post-sale service, dormancy, maintenance or cash-out fee (Fla. Stat. § 501.95).

**2026-10-28 owner decisions:** approved denominations are **$50, $100, $150, $200**; custom amounts
are **$25–$500**; a completely unused certificate may be refunded within **14 days**; certificates
are transferable by valid code, partial redemption is allowed, and the remaining balance is
preserved. No voluntary cash redemption except where legally required. The final public wording
still needs legal review.

**2026-10-28 gift administration:** paid webhooks create one durable certificate under
`gifts/certificates/` (idempotent by Stripe event). The certificate ledger records original value,
remaining balance, purchaser/recipient fields, payment references and every redemption. Owner-only
lookup, inventory, partial redemption, summary metrics and financial controls are under
`/api/gift-admin`. **Gift administration is protected by Hayli's password session.** `/gift-admin/`
has a normal login screen, HttpOnly session cookie, CSRF protection, rate limiting, audit records
and a verified-email recovery flow. The legacy shared bearer token is no longer accepted by the
register; the photo token has no financial authority.

**2026-10-28 delivery/balance update:** after a verified paid webhook and one durable issuance, the
webhook sends the branded certificate (HTML + plain text) to the purchaser immediately and, when
the purchaser selected email delivery, to the recipient immediately through Resend with
idempotency keys. Delivery failure returns a retryable error and never creates a second
certificate. A purchaser may choose a future **valid-from** date; delivery remains immediate, and
the ledger rejects redemption until `12:00 AM America/Chicago` on that date. No scheduler,
scheduled-delivery record or scheduler secret is required. The redemption page can verify a
code's remaining balance through `GET /api/gift-balance` without exposing names/contact details.
The purchase has not been exercised with a real Stripe payment.


**2026-10-28 password administration:** `/gift-admin/` no longer asks for a bearer token.
The owner creates the administrator password once using `GIFT_ADMIN_SETUP_CODE` (a Cloudflare
secret), then signs in normally. Passwords use PBKDF2-SHA-256 (100,000 iterations, random salt);
only the hash is stored server-side. Sessions are random opaque tokens in a `__Host-` HttpOnly,
Secure, SameSite=Strict cookie with a two-hour expiry. Every financial POST requires the session
CSRF token and the administrator password again (step-up). Login is rate-limited and returns a
generic failure. The dashboard lists/search/filters/paginates the certificate inventory, shows
liability totals, lets Hayli review a record, resend, redeem, refund or void an unused
certificate, and shows activation status. Backup-email verification and single-use
recovery links are implemented through Resend. Phone OTP is deliberately not offered until an
SMS provider is approved, configured and tested; the page does not claim otherwise. Provider
research and the security design are in `docs/operations/SMS-RECOVERY-RESEARCH.md`.

**2026-10-28 production PBKDF2 compatibility fix:** Cloudflare Workers WebCrypto raises
`NotSupportedError` for PBKDF2 above **100,000 iterations**; the previous 210,000-iteration
setting caused the production enrollment HTTP 500. New hashes therefore use 100,000 iterations,
which is **below current OWASP PBKDF2 guidance**; this is a runtime compatibility ceiling, not the
preferred permanent architecture. Unique 16-byte random salts, a minimum 12-character/three-class
password policy, distributed rate limiting (per-IP and account-wide counters persisted in the
ledger, not per-isolate memory), generic login failures, session hardening, CSRF and password
step-up remain in force. The stored format is `pbkdf2-sha256$<iterations>$<salt>$<hash>`, so the
algorithm and cost stay explicit; older higher-cost hashes remain recognizable and are rehashed
after a successful login on a runtime that can compute them. A server-side pepper was evaluated
but is not enabled because it requires a new managed secret and a migration format; Argon2id was
not adopted because Workers has no native Argon2 and adding a WASM KDF has unapproved dependency,
CPU and memory consequences. Planned hardening is a platform-supported stronger KDF or an
approved WASM Argon2id/pepper migration with versioned hashes. No production administrator existed
when this failed, so enrollment can be safely retried without deleting state. Cryptographic
failures return a sanitized `auth_crypto_unavailable` response rather than an unhandled exception.

**2026-10-28 refund/void update:** `POST /api/gift-admin` accepts `action: "refund"` or
`action: "void"` for an **active, completely unused** certificate. A refund retrieves the original
Checkout Session's PaymentIntent, submits a Stripe refund with the fixed idempotency key
`gift-refund-<certificate code>`, and only then marks the durable ledger `refunded` with the Stripe
refund id. A retry reuses the same Stripe idempotency key, so it cannot issue a second refund. A void
marks the unused certificate `void` without moving money. Both actions record a ledger adjustment.
No live Stripe refund or void has been performed.


## 1. What is built

| Piece | Where | Status |
| --- | --- | --- |
| Public page (explanation, sample, delivery choices, request/purchase UI) | `/gift-certificates/` | **Live (request mode)**; purchase UI gated |
| Safe redemption instructions page (QR target) | `/gift-certificates/redeem/` | **Live**, noindex, never looks up or changes a certificate |
| Checkout-return page (noindex, never claims issuance) | `/gift-certificates/success/` | **Live** |
| Printable certificate + working QR (owner tool) | `scripts/gift-certificate.mjs` (`npm run gift:certificate`) | **Working**, QR self-verified |
| Stripe Checkout session creator | `functions/api/gift-checkout.ts` | **Built**, amounts/delivery/email/valid-from validated; dormant behind `enabled: false` |
| Stripe webhook (signature-verified payment confirmation) | `functions/api/stripe-webhook.ts` | **Built**, idempotent issuance, immediate delivery and midnight-Central activation |
| Owner gift register | `/admin/?view=gift` (legacy `/gift-admin/` redirects) + `/api/admin/gifts` | **Live in Finance**; owner auth, inventory/search/filter, details/history, resend, redemption, Stripe refund, void; financial actions require step-up and audit |
| Fulfillment notification (paid → owner alert with code) | `src/lib/gift/fulfillment.ts` | **Built**, unit-tested |

## 2. Purchase lifecycle

```
customer request (/gift-certificates/ form)
  → owner confirms amount + recipient details
  → owner sends a payment path (Stripe Checkout once enabled, or a Stripe payment link/invoice)
  → payment verified: Stripe webhook (signature-verified, paid status only)
  → owner receives a fulfillment alert with the unique certificate code
  → purchaser and optional recipient receive the certificate immediately
  → recipient redeems by code on or after the valid-from date
```

The success URL a customer sees after paying **never** issues anything: only the verified webhook
authorizes issuance. The certificate code derives from the Stripe event id, so a retried webhook
can never mint a second code; the ledger records the Stripe event id as the durable dedupe key.

## 3. Automatic vs manual (be honest about it)

| Step | Automatic today | Manual today |
| --- | --- | --- |
| Public explanation + request capture | ✔ (website, lead relay) | — |
| Purchase amount/email/delivery validation | ✔ server-side | — |
| Card payment | ✖ (gate closed) | Owner activation required |
| Payment verification | ✔ signature-verified paid webhook | — |
| Certificate issuance | ✔ idempotent durable ledger | — |
| Purchaser certificate email | ✔ Resend, purchaser confirmation | — |
| Immediate recipient email | ✔ when selected | — |
| Future valid-from date | ✔ activation enforced at midnight Central | Purchaser selects a date |
| Printable certificate | ✔ tool produces the file with QR | Owner prints/sends if chosen |
| Redemption + balance updates | ✔ server ledger/admin | Owner approves redemption |
| Refunds/voids | ✔ unused certificate, Stripe refund + durable adjustment | Owner action; no live test yet |

The request acknowledgment is automatic. Certificate email delivery uses Resend with idempotency
keys; a failure is retryable and never mints a second certificate. The printable file remains
available through `npm run gift:certificate`. The public sales gate remains off.

## 4. Activation checklist (owner decisions required)

1. **Denominations:** approved values and custom bounds are already in
   `giftCertificateConfig.denominations` / `allowCustomAmount`; do not re-approve.
2. **Final legal review:** coverage wording, redemption steps, refund/transfer/unclaimed-property
   language, and the valid-from-date consent. The 2026-10-28 public terms prohibit expiration
   and post-sale fees; keep them unless counsel confirms a stricter requirement.
3. **Stripe:** confirm enabled payment methods and set `STRIPE_SECRET_KEY` (Secret) and
   `STRIPE_WEBHOOK_SECRET` (Secret) in the Cloudflare **production** environment, register the
   webhook endpoint `https://sparkling-standard.com/api/stripe-webhook` for
   `checkout.session.completed`, and turn on Stripe receipts.
4. **Configure `GIFT_ADMIN_SETUP_CODE`** (a one-time Cloudflare secret), open `/gift-admin/`, and
   complete the password + backup-email setup. Verify the backup email before relying on recovery.
5. **Flip `enabled: true`** only after 1–4 are done.
6. **Test:** one owner-authorized live purchase at the smallest denomination, confirm the webhook
   alert, immediate purchaser/recipient email, certificate, future valid-from redemption gate, one
   partial redemption and the owner register. Test one unused certificate refund and one unused
   certificate void in Stripe test mode; confirm the ledger adjustment.
7. Keep the reservation 60-day window out of certificate validity — they are different policies.

## 5. Accounting (obligations, not revenue)

A sold certificate is a liability until redeemed. Keep a private ledger
(`docs/operations/GIFT-CERTIFICATE-LEDGER-TEMPLATE.csv`, imported into a Google Sheet) with:

| Column | Purpose |
| --- | --- |
| `certificate_code` | Unique code on the certificate. |
| `issue_date` | When it was issued. |
| `original_value_usd` | Purchased value. |
| `payment_reference` | Stripe payment/event id (or manual transaction note). |
| `purchaser_name`, `purchaser_email` | Purchaser records. |
| `recipient_name`, `recipient_email` | Recipient records (optional email). |
| `gift_message` | Kept for re-issuing the certificate if needed. |
| `redemption_date`, `reservation_reference`, `amount_applied` | One row per redemption. |
| `remaining_balance_usd` | `original_value − sum(amount_applied)`. |
| `refund_or_cancel`, `notes` | Exceptions and why. |

Rules: never redeem without the code; never apply a certificate twice; a zero balance certificate
cannot be applied again; refunds follow the owner's approved policy (Stripe can refund the original
payment). Never store card numbers anywhere — Stripe holds only payment references.

## 6. Security properties

- No card data ever reaches the website or function (`Stripe-hosted Checkout` only).
- Webhook signature verification is constant-time and timestamp-bounded (5 minutes), so a captured
  header cannot be replayed later.
- Only `checkout.session.completed` with `payment_status: 'paid'` authorizes issuance; unpaid or
  ignored events never do.
- A paid purchase that cannot be forwarded returns HTTP 500 so Stripe retries instead of losing it.
- Certificate QR codes contain only `/gift-certificates/redeem/?ref=<code>` — no names, emails or
  addresses — and that page neither looks up nor mutates anything.
- Codes use an unambiguous alphabet (no I/L/O/0/1) and are deterministic per purchase.
- Gift financial actions accept **only** an authenticated Hayli session plus CSRF and password
  step-up. The photo owner token and legacy shared gift token are not alternatives.
- Delivery emails use fixed idempotency keys, so a retried webhook resends safely without minting a
  second certificate. Valid-from activation is server-enforced against `America/Chicago` midnight.
- The owner register is noindex, stores no password in the browser, and keeps only the CSRF token
  in memory/session state. The session cookie is HttpOnly, Secure and SameSite=Strict.
- Refunds use the original Checkout Session's PaymentIntent and a fixed per-certificate idempotency
  key. The ledger is marked only after Stripe confirms; a failed ledger update is reported for
  retry. No live refund or void was performed.
- Backup and retention separation are documented in `docs/operations/R2-STORAGE-AND-BACKUP.md`.

## 7. Checkout gift redemption

`POST /api/estimate-checkout` accepts the optional `gift_code` field from the residential, STR and
facility payment forms. The estimate final step presents the promo and gift fields together with one
**Apply Discounts & Gift Certificates** action; either code may be supplied alone, changed or
removed. Applying a code checks availability only and never redeems value.

The server validates the code, active status and Central-Time activation, then durably reserves the
available balance for up to 120 minutes. Only the remaining amount is sent to Stripe, with a minimum
card remainder of $0.50. A fully gift-covered order creates no Stripe session: the server commits the
reservation, records the order, emails the customer receipt and notifies the owner.
`checkout.session.completed` commits a reservation after the card remainder is paid;
`checkout.session.expired` releases it. Idempotency includes the gift reservation amount, and gift
codes are stripped from the ordinary lead relay. Automated tests cover partial redemption, gift-only
completion, unknown codes and webhook commit/release; no live redemption has been performed.

**Financial order with a promotion:** the winning eligible promotion reduces the authorized cleaning
subtotal, applicable tax is calculated on that result, and gift value settles the amount payable. A
gift certificate is payment tender, not a promotional discount; it never changes the certificate
face value or the promotion's minimum-spend basis. The itemized estimate presents the gift line
first and the promotion line second for the customer, while the backend keeps the financially
correct order. The customer receipt separates gift tender, card amount and total paid.

## 8. Known gaps before live gift sales

- Automatic gift credit is implemented but has not been exercised with a real certificate or live
  Stripe checkout. Post-payment cancellation/refund handling must restore or refund the gift credit
  through the owner workflow; it is not automatic yet.
- Stripe refund execution and unused-certificate voiding are implemented but have not been
  exercised against live Stripe. Chargeback/dispute reconciliation remains manual.
- The owner register supports redemption, refund and void for unused certificates; it is not a
  general accounting replacement, and partial refunds/chargeback adjustments are not exposed.
- The final gift terms/legal review and a live test purchase are still required before
  `enabled: true`.

The last sentence is historical: the owner enabled public sales on 2026-10-29. Legal review and a
live purchase remain outstanding; no live purchase has been run.

## 9. Administrative management (2026-10-30)

**Admin → Gift Certificates** now reads the same R2 ledger and exposes:

- search by code, purchaser, recipient or email and a status filter
  (active, scheduled future activation, fully redeemed, refunded, voided);
- a detail view with purchaser and recipient contacts, original/redeemed/remaining value,
  valid-from date and activation state, issue date, Stripe session reference, message,
  redemption history and refund/void adjustments;
- the existing password-protected redeem and void actions.

### Invoice-linked redemption

Open an invoice with a balance and choose **Apply Gift Certificate**. The server:

1. verifies the certificate is active at the current Central Time;
2. debits the remaining gift value once, keyed by a redemption reference;
3. records an invoice payment with provider `external` and gift metadata;
4. updates the invoice paid/balance/status and audit log.

A retry with the same reference cannot credit the invoice twice. The gift ledger remains the
authoritative balance; the invoice payment is the matching accounting record. Partial redemption
is supported (a $150 certificate can apply $90 to a $230 invoice, leaving $60 on the gift and $140
due).

### Verification

- The repository's Stripe **sandbox** harness now passes 23/23 real test-mode checks: customer,
  attached test card, invoice finalisation/payment/refund, SetupIntent, saved-card retrieval,
  off-session charge/refund, administrative checkout link, reconciliation idempotency, webhook
  signature acceptance/tamper rejection, missing-authorization rejection and cleanup.
- Gift issuance, activation, partial redemption, refund and void logic are covered by the existing
  unit suite with a synthetic ledger.
- A completed real gift Checkout (hosted card entry) and a real Stripe-delivered gift webhook have
  **not** been run. That requires a controlled test-mode purchase and webhook forwarding; do not
  report the gift purchase as live-verified until it is recorded here.
