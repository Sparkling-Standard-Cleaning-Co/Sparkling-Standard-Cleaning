# Customer Billing & Payments workspace, saved cards and authorized card collection

Date: 2026-12-19
Branch: `production-safe`
Starting local commit: `797355a3df02210aa05af597e1d6739f18566ea0`
Production application commit: `de6c20ada43987515359d286da2d0416d29b20ce` (`main`)
Production D1: **77 migrations** (migration `0078` remains local/unapplied)

This record is redacted: no customer name, address, contact detail, invoice number, payment or
provider identifier is reproduced here. The private owner recovery preview remains outside the
repository.

## 1. Existing architecture assessment

Reused and extended the existing payment stack rather than creating a parallel payment platform:

- `payment_authorizations` + signed `agreements` (`createPaymentAuthorization`,
  `signPaymentAuthorization`, `/payment-authorization/` page);
- hosted Stripe Checkout setup mode (`createSavedCardSetupSession`, webhook
  `recordSavedCardSetup`, `saved_payment_methods`, `payment_method_consents`);
- off-session PaymentIntent execution and Stripe webhook reconciliation;
- admin invoice/payment infrastructure (`createInvoice`, `recomputeInvoiceFinancials`,
  `deliverInvoiceReceipt`, audits);
- deployment gates `ADMIN_STRIPE_SAVED_CARDS_ENABLED` and `ADMIN_STRIPE_OFF_SESSION_ENABLED`;
- finance write permission, CSRF, branch scope and MFA step-up (`requireStepUp`).

No Stripe SDK package is installed; the existing direct REST integration was reused. Stripe
behavior was checked against current official documentation (Checkout setup mode, saving payment
methods for off-session use, PaymentIntent off-session and `requires_action` semantics).

## 2. Admin navigation

**Admin → Customers → Customer File → Billing & Payments**

The workspace includes the billing profile/financial party, primary actions (**Charge card**,
**Collect invoice payment**, **Add payment method**, **Manage payment methods**, **View
authorizations**, **Request authorization**, **Enable / disable automatic payments**, **View
invoices, payments & receipts**), saved payment methods, structured authorizations and signed
documents, automatic-payment readiness/toggle, outstanding invoices and recent payments.

## 3. Implemented capabilities (local only; not deployed)

### Migration `0078` (expanded, additive, not applied to production)

- `customer_payment_preferences`;
- `saved_payment_methods.billing_name`, `updated_at`, partial unique index for one active default;
- `payment_authorizations.authorization_kind` (`one_time`/`recurring`), `frequency`,
  `collection_timing`, `expires_at`, `revoked_at`, `revoked_by_admin_user_id`;
- `payment_method_enrollments` (hosted card setup identity/status);
- `card_charge_requests` (idempotency key, initiator, mode, invoice/authorization/card relation,
  charge details, outcome/error/provider status, payment relation);
- bounded geocoding retry fields on `properties` (from the preceding milestone).

### Billing workspace and saved cards

- `src/lib/admin/billing-workspace.ts` loads the existing billing name/email/address and financial
  party, all saved cards with masked metadata, structured authorizations with scope/validity/usage
  history/signed text, services, outstanding invoices and deployment state. Provider payment-method
  identifiers and raw card data are never sent to the workspace response.
- Multiple saved payment methods are supported. The default-card index enforces at most one active
  default. `setDefaultSavedPaymentMethod` changes only the default; `revokeSavedPaymentMethod` marks
  a card removed without deleting history. Card selection always uses the saved-method record id;
  server checks ownership and resolves the provider identifier.
- `createCustomerCardSetupSession` creates a Stripe-hosted setup session and enrollment record
  directly from the Customer File. `recordSavedCardSetup` verifies the SetupIntent/PaymentMethod
  customer association, stores only brand/last4/expiry/billing name, preserves an existing default
  when adding another card, marks the enrollment completed and optionally activates a pending
  authorization. The setup-link result page now handles saved/cancelled status without a token.
- No raw PAN, CVV or card data is accepted by application endpoints, logged, placed in notes or
  stored. A one-time Checkout payment is not treated as a saved card.

### Manual Charge card / Collect invoice payment

- `src/lib/admin/card-charges.ts` implements server-side preview and execution.
- `preview_charge` returns customer, selected card, service description/address, subtotal, tax,
  adjustments, total, invoice relation, authorization scope/limit/status and permitted/denied
  reasons.
- Execution requires finance write permission, CSRF, MFA step-up where applicable, password
  reauthentication, preview total confirmation, active saved card ownership, active structured
  authorization (service/property/method/amount/timing/expiry), deployment gate, and completed
  service where required. A new-amount charge creates a corresponding itemized invoice (service
  line plus optional owner-entered tax line) and never marks an appointment completed. An existing
  invoice always uses its authoritative remaining balance; finalized invoice totals are never
  editable and partial card collection against an invoice is not offered (existing manual payment
  recording remains unchanged).
- `card_charge_requests.idempotency_key` prevents duplicate confirmation retries and concurrent
  duplicate submissions from creating multiple invoices or provider charges. The provider payload
  metadata records initiator, payment id, invoice id, authorization id, saved method id and charge
  request id.
- Outcomes are persisted distinctly: succeeded, processing, requires_action (actionable), declined
  (402/declined codes), failed, and uncertain (network/timeout/5xx). An uncertain outcome leaves the
  payment pending with `provider_status: uncertain`, blocks a new charge for that invoice, and can
  be reconciled through the provider webhook or `reconcile_card_charge` without blind retry.
- Manual one-time charges are independent of the automatic-payment preference: automatic payments
  OFF does **not** block a separately authorized manual card charge or manual invoice payment.
- A manual charge success records a payment, recomputes the linked invoice, consumes a one-time
  authorization (`used`), preserves a recurring authorization as active, records consumption in
  payment metadata, and audits the request.

### Authorization management

- One-time and recurring structured authorizations are distinguished. One-time becomes `used` after
  one successful charge; recurring stays active until revoked/expired and records multiple uses.
  Recurring authorization creation requires frequency and expiration; effective expiry is enforced
  even before a status update. Revoking is audited and blocks later collection.
- The workspace shows authorization kind, frequency, status, maximum per charge, service/property,
  collection timing, expiry/revocation, linked masked card, consumption count/total/last use and
  signed authorization text; executed signed packets remain viewable through the existing document
  request detail.
- No historical authorization or consent was fabricated and no signed document was modified.

### Automatic collection engine (prepared, not activated)

- `collectAuthorizedInvoiceAutomatically` isolates system-initiated collection behind automatic
  preference ON, a verified **recurring** authorization (one-time cannot enable automatic
  payments), completed service, finalized open invoice, active linked card, scope/limits/validity,
  deployment gate and idempotent request identity. It reuses a recurring authorization rather than
  consuming it as single-use.
- Enabling automatic payments records the preference only (no charge, old-invoice collection or
  subscription). No worker, cron, invoice event or admin action calls the automatic collection
  function. No Stripe subscription or automated billing trigger exists.
- Proposed owner-review policy: completed service → finalized matching invoice → verified recurring
  authorization → automatic preference ON → active linked saved card → one idempotent attempt under
  owner-approved timing and notification rules. Activation requires owner approval of timing,
  recurring authorization-document terms/values, deployment gates, retry/failure policy and
  receipt/notice rules.

## 4. Authorization document findings (production, read-only)

- Production templates reviewed: `Saved Payment Method Authorization (After-Service Charges)`
  (`2026-11-23.customer-release.v1`, approved) and `Recurring Payment Authorization`
  (`2026-11-23.customer-release.v1`, approved), plus the existing `Additional Service and Add-On
  Authorization`.
- No document titled **Card Charge Authorization** exists in the repository or production document
  templates. The one-time card charge document is the Saved Payment Method Authorization
  (After-Service Charges), which explicitly does not authorize recurring charges and requires
  customer, property, covered service, maximum charge and expiration.
- The Recurring Payment Authorization requires customer, property, covered service, frequency,
  per-charge maximum, authorization period/expiration, first charge date and collection timing; it
  applies only when recurring saved-method charging is enabled for a specific arrangement. A price
  change requires new written authorization.
- For the affected customer, the executed packet contains signatures on both generic templates, but
  the signed texts contain none of the customer-specific required values and there is no structured
  `payment_authorizations` record, saved card or consent record. The signed packet is preserved; it
  is not treated as a verified structured authorization.
- The existing approved document workflow (document composer/signing request) can be used to obtain
  an owner-approved structured replacement/supplement. Creating recurring legal wording or
  activating automatic collection requires the owner's explicit decision.

## 5. Verification

- Focused unit files: **55/55 passed** (`card-charges`, `automatic-payments`, recurring integrity
  and recurring lifecycle).
- Full unit suite: **1,332 tests — 1,331 passed, 1 pre-existing skip, 0 failed**.
- `astro check`: **0 errors** (11 pre-existing hints).
- Build: **45 pages**.
- `npm run validate`: **2,717 internal links** across 45 pages; SEO, marketing registry, QR and
  checklist leak checks passed.
- Browser: `tests/browser/admin-customer-file.test.mjs` **1/1 passed** — Customer File Billing &
  Payments workspace, two masked cards, add-payment-method hosted setup link, automatic toggle,
  Charge card preview/confirmation/result through mocked admin APIs, mobile 390px fit/no overflow,
  zero page errors.
- Pre-existing CI flaky browser test (`admin-usability-corrections.test.mjs` line 311/329) was not
  repeatedly rerun; the full browser suite was not rerun.

## 6. Provider and production call counts

- Live Stripe calls: **0**; test-mode network calls: **0** (all mocked).
- Geocoding / MapMap / Google Calendar calls: **0**.
- Resend calls / customer messages: **0**.
- Manual production Worker triggers: **0**.
- Production writes / migrations applied / deployments: **0**.
- Read-only production inspections: D1 SELECTs, deployment/worker lists and CI status only.

## 7. Commit, CI and deployment

- Local changes are committed on `production-safe`; no push or deployment.
- Production remains on `de6c20a` with 77 migrations; Preview remains at the previous deployment.
- Migration `0078` (expanded) must be approved and applied under the verified-backup procedure
  before deploying code that depends on its columns/tables.
- No new CI run exists for the local commit because it has not been pushed.

## 8. Status distinctions and remaining gaps

- **Implemented locally / locally verified:** workspace, multi-card management, hosted enrollment,
  manual Charge card preview/execution/custom amount/invoice collection, authorization management,
  separate manual/automatic boundaries, automatic engine function, migration 0078, tests and docs.
- **Not deployed:** no production Pages/Worker deployment or migration.
- **Not activated:** automatic collection trigger, recurring autopay terms, deployment gates, live
  card enrollment/charges. No live payment functionality or production readiness is claimed.
- **Remaining owner decisions:** approve migration and release; approve recurring authorization
  terms and collection timing policy; approve customer paperwork/structured authorization and card
  enrollment for the affected customer; decide weekly day/time/first date/price and property
  correction. Existing outstanding items (Plan B next scheduled worker run, pre-existing flaky
  browser test) remain.
