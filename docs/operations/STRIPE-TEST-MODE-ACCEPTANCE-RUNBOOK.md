# Stripe Test-Mode Acceptance Runbook and Simulation Evidence

**Status:** Local isolated simulation passes on fictional records and mocked Stripe HTTP responses. No live or test-mode network charge was created in this session. **2026-12-27 production update:** production legitimate payment capabilities were enabled (`PORTAL_BILLING_ENABLED=true`, `ADMIN_STRIPE_PORTAL_ENABLED=true`, `ADMIN_STRIPE_REFUNDS_ENABLED=true`) alongside the existing four gates; production `/api/estimate-checkout` reports `mode:"live"` and all checks true. No live charge, refund, saved-card enrollment or customer portal session was performed; first live acceptance remains owner action. `COMMERCIAL_CHECKOUT_ACTIVATED` remains intentionally false: public commercial checkout is withdrawn by owner policy, and commercial work uses the proposal -> signed agreement -> owner-issued invoice payment-link workflow. See `docs/verification/2026-12-27-PRODUCTION-ACTIVATION.md`.

## Production gates as of 2026-12-27

Enabled in production Pages:

- `ADMIN_STRIPE_BILLING_ENABLED`
- `ADMIN_STRIPE_SAVED_CARDS_ENABLED`
- `ADMIN_STRIPE_OFF_SESSION_ENABLED`
- `ADMIN_STRIPE_AUTOMATIC_COLLECTION_ENABLED`
- `PORTAL_BILLING_ENABLED` (newly enabled)
- `ADMIN_STRIPE_PORTAL_ENABLED` (newly enabled)
- `ADMIN_STRIPE_REFUNDS_ENABLED` (newly enabled)

`COMMERCIAL_CHECKOUT_ACTIVATED` is intentionally absent/false for public commercial checkout (see above).

## Implemented workflow

### Customer 360 / Billing workspace

- **Guided payment setup** panel shows, in order:
  1. Stripe customer association
  2. Saved card (masked brand/last four/expiry only)
  3. Customer/plan-specific signed authorization status, scope, maximum per charge, expiry, collection timing and first eligible charge
  4. Automatic-payment preference and prerequisites/blockers
  5. Outstanding invoices and failed/processing payment actions required
- **Generate from current plan** prefills a customer/plan-specific recurring authorization:
  - customer, property, service, frequency, first charge date from the active plan
  - amount = ongoing per-visit price
  - maximum per charge = current per-visit price (editable before creation)
  - one-year expiration suggestion (editable)
  - collection timing default `after_service`
  - creation still requires explicit **Create signing link**
- Pending standalone authorizations can issue a **fresh single-use signing link** without creating a duplicate authorization. The previous token is invalidated by hash rotation.
- Existing signed packets are reviewed and linked only when the executed document explicitly states customer, property, service, frequency, maximum, timing, expiration and first charge date. Generic historical authorizations fail closed and are surfaced with missing requirements.
- Stripe-hosted setup is used for card enrollment; only brand, last4, expiration, billing name and Stripe payment-method identifier are stored (identifier is not exposed to customer portal responses).

### Customer portal

- Displays masked saved cards, authorization scope/maximum/expiry/timing, automatic-payment state and blockers.
- Customers can start Stripe-hosted card enrollment when saved cards are enabled and server Stripe credentials exist.
- Customers can set a default card, remove a card (which also turns off automatic payments if enabled), request a new payment authorization, and enable/disable automatic payments with explicit consent when gates and prerequisites are complete.
- Consent events are recorded in `customer_consents`; portal actions are audited.

### Safety invariants verified in simulation

`tests/payment-acceptance-simulation.test.ts` (all pass):

- Plan-specific authorization content contains customer, property, frequency, maximum, timing, expiration and first charge date; generic text fails coverage evaluation.
- Fresh signing link rotation invalidates the previous token.
- Stripe-hosted setup + webhook reconciliation creates one masked saved card and one enrollment consent; replay of the same webhook session is idempotent (no duplicate card or consent).
- Portal autopay enablement requires all gates + signing authorization + saved card + explicit consent.
- Completed recurring invoice automatic collection charges once, marks invoice paid, records payment/ledger and does not duplicate on replay.
- Declined card (`card_declined`) marks payment failed and leaves invoice open.
- `authentication_required` leaves payment pending/`requires_action` and exposes the processing state.
- Provider 500/uncertain outcome remains uncertain and does not mark the invoice paid.
- Expired authorization blocks provider calls and leaves invoice unpaid.
- One-time authorization cannot enable recurring automatic payments.

Additional existing unit suites (`card-charges`, `automatic-payments`, `authorization-reconciliation`, `payment-webhook`, `card-charges`, `tips`, `refund` coverage in the full unit suite) also exercise idempotency, manual charges, refunds, receipts and authorization scope.

## Minimal secure configuration for live/test-mode acceptance

Add these only to the deployment environment (never to source, tickets, screenshots or reports):

| Variable | Purpose |
| --- | --- |
| `STRIPE_SECRET_KEY` | Stripe test-mode secret key (`sk_test_...`) for the isolated acceptance deployment |
| `STRIPE_WEBHOOK_SECRET` | Signing secret for the test-mode webhook endpoint (`whsec_...`) |
| `PUBLIC_SITE_URL` | HTTPS origin used for hosted setup/cancel URLs (already required in production) |
| `ADMIN_STRIPE_SAVED_CARDS_ENABLED=true` | Enables hosted card setup in the acceptance deployment |
| `ADMIN_STRIPE_OFF_SESSION_ENABLED=true` | Enables off-session charge attempts |
| `ADMIN_STRIPE_AUTOMATIC_COLLECTION_ENABLED=true` | Enables automatic collection after completed service |
| `ADMIN_STRIPE_BILLING_ENABLED=true` | Enables billing workspace/portal billing features |

Use Stripe **test mode** only, a dedicated test webhook endpoint pointing at the isolated Preview/acceptance deployment, and the Stripe test cards documented by Stripe (for example `4242 4242 4242 4242`, decline and authentication-required test cards). Never use a live key for acceptance.

## Physical/manual acceptance procedure (owner-authorized, not yet run)

1. Deploy the candidate to an isolated Preview environment with test-mode keys above and a test webhook secret; keep production untouched.
2. Seed one fictional customer/property/active weekly recurring plan and one completed visit invoice.
3. From Customer 360 Billing: generate the plan-specific recurring authorization from the plan; open the signing page; sign as the fictional customer.
4. Start portal/card setup from the customer portal; complete Stripe-hosted setup with a Stripe test card. Confirm masked card appears, webhook marks enrollment complete and authorization becomes active.
5. In the portal, enable automatic payments with consent. Confirm consent row and preference.
6. Trigger automatic collection for the completed-service invoice (application lifecycle or owner-controlled action). Confirm Stripe test PaymentIntent id, payment ledger row, invoice paid and receipt event.
7. Replay the same webhook event and repeat collection request; confirm no duplicate charge/payment.
8. Test a declined card (`4000 0000 0000 0002`), an authentication-required card (`4000 0025 0000 3155`), and an uncertain/provider-error scenario; confirm invoice stays open and UI shows required action.
9. Revoke the authorization; confirm new automatic charges are refused. Revoke the saved card in the portal; confirm autopay turns off.
10. Refund a test payment in Stripe; confirm webhook/ledger reconciliation and receipt recovery.
11. Record evidence (Stripe event IDs, D1 audit IDs, before/after counts) in the private release log. Do not use real customer data or send real customer email.
