# 2026-12-25 signed document retrieval and authorization reconciliation

## Scope

- Investigated the existing executed card/recurring payment authorization documents,
  signature records, audit trail and Stripe customer/payment history.
- Corrected signed-document retrieval and added owner-facing reconciliation of existing
  executed authorizations and existing Stripe customer cards without duplicate signatures
  or fabricated consent.
- No live charge, refund, customer email, payment-preference change, automatic-payment
  enable/disable action, duplicate signing request, or alteration of a signed document
  occurred.

## Production findings (read-only)

- Signing request `signreq_e80ecccf-a2d3-4c40-8701-fd3624dff90f` (Recurring Residential
  Packet) is `signed`, executed `2026-12-14T20:24:19.956Z`, executed SHA-256
  `4cca61cd744ceeeb64f33d4037710b47c5823738732e48f81b9596a312b969ec`.
- All 11 document signatures are `signed`; signature audit records the execution at
  `2026-12-14 20:24:20` (`documents.signed`, detail `11/7`). Owner, admin and customer
  notification delivery events for the executed copy are recorded as sent.
- `Recurring Payment Authorization` (`2026-11-23.customer-release.v1`, document SHA-256
  `63a3bc7b18ab4d831678ef53fc94dceeb03e9a998905cf497a7c4d0a12f1fd6f`) is the generic template
  text. The signed document does not state the customer/property/service, weekly frequency,
  per-charge maximum, expiration/authorization period, first eligible charge date or an
  unambiguous collection timing. It does not cover the current active weekly $180.00 plan.
- `Saved Payment Method Authorization (After-Service Charges)` explicitly states it is a
  one-time after-service authorization and does not authorize a recurring charge.
- The executed packet's historical pricing snapshot remains the biweekly $200.00 recurring
  arrangement and $272.00 initial Deep Cleaning; the current active plan is weekly $180.00
  with first visit January 1, 2027. A revised customer-specific authorization is required;
  the new workflow prefills the plan terms and leaves the maximum and expiration for owner
  confirmation. No new signing request was created or sent.
- Stripe customer association exists (`cus_VprKJl7n9VuyWB`), with two successful Stripe
  payments recorded: $287.00 ($272.00 service + $15.00 tip) on 2026-12-19 and $190.00
  ($180.00 service + $10.00 tip) on 2026-12-24. Production had **0 saved payment methods,
  0 payment-method consents, 0 enrollments, 0 structured authorizations and 0 automatic
  payment preferences**. The existing one-time invoice Checkout path does not request
  `setup_future_usage`; historical payment success is never treated as saved-card consent.
- Direct Stripe-side card-list verification uses the live server secret and is exposed
  through the new owner read-only inspection workflow. That live click was not performed
  by the agent because no owner login session is available; the production database has no
  recorded reusable saved card, and the workflow will confirm/import only an actual card
  attached to the same Stripe Customer, otherwise use hosted enrollment.

## Implemented

- Migration `0081_authorization_reconciliation_provenance.sql` adds additive provenance
  columns to `payment_authorizations` (source signing request/signature/SHA-256, reconciling
  admin, timestamp, evidence JSON) and `saved_payment_methods` (source, reconciling admin,
  timestamp, evidence JSON). No historical row is rewritten.
- `src/lib/admin/authorization-reconciliation.ts`:
  - conservatively evaluates actual signed payment authorization text against the selected
    active recurring plan and collection timing for customer, property, service, frequency,
    per-charge maximum, timing, expiration and first charge date;
  - refuses to link when terms are missing/mismatched (including generic templates,
    one-time authorizations and old frequency/price terms);
  - links an eligible executed authorization using a copied immutable evidence snapshot
    while leaving the original signing request, signature, content, execution date and
    audit trail untouched;
  - inspects the Stripe customer and attached cards read-only, and reconciles only a card
    verified to belong to that same Stripe customer and not expired; import records source
    `stripe_reconciliation` with evidence JSON, no invented consent row and no charge;
  - never changes automatic-payment preferences and never enables charging.
- API: GET `payment-authorizations?view=signed-authorization-review` and
  `view=stripe-payment-methods`; POST `link_signed_authorization` and
  `reconcile_payment_method` (step-up where MFA is enabled). All are authenticated,
  branch-scoped and CSRF-protected for writes.
- Admin UI: Customer File -> **Existing signed authorizations & Stripe saved cards** with
  review, prefill revised request, inspect Stripe cards, reconcile existing card and hosted
  card-setup actions. Signed authorization rows show source executed-document provenance.
- Document retrieval repair:
  - `openDocumentRequest` now loads the Documents & Agreements workspace when invoked from
    the customer file (previously the target lived inside a hidden view, leaving the button
    apparently dead); `openInvoice`, `openRequest` and `openCustomer` similarly ensure their
    target view is active.
  - Signing request detail shows packet versions, signer, signed timestamp, signature
    status, document hash, consent version, individual signed-document preview, executed
    PDF preview/download, source packet and the execution/signature audit trail.
  - GET `documents?view=signature-document` returns authenticated immutable signed content
    for the preview; GET `view=executed` serves the stored private R2 PDF inline or as an
    attachment with an immutable-snapshot PDF fallback and descriptive errors when no
    executed copy exists. No preview/download writes to D1/R2.
  - The customer file now lists all signing packets (not only the newest six).
- Historical executed authorization/invoice/receipt buttons use the existing role/branch
  checks and now open their intended target views rather than silently writing into hidden
  DOM.

## Verification

- Local full unit suite: **1,351 tests, 1,350 pass, 1 pre-existing skip, 0 fail**.
- Focused authorization/Stripe/document API tests: **5/5 pass** (complete coverage,
  generic/one-time refusal, owner link with original-record deep equality, Stripe
  read-only inspection/reconciliation, authenticated PDF/signed-content access and
  cross-branch denial).
- Local focused browser tests: new customer-workspace document retrieval/reconciliation
  regression **1/1 pass**; existing signing-request detail/customer-file tests **4/4 pass**.
- `npm run verify`: astro check **0 errors**, build **45 pages**, validation **2,717 links**.
- Production migration applied after verified encrypted backup:
  - Archive `sparkling-standard-backup-2026-12-25T20-45-19-reconcile-release.ssbk`,
    **4,639,761 bytes**, SHA-256
    `4ec9e0e4aec13eb350943674ba93ff75be4a8c3f2c3d8a774c72965018bd728c`;
    backup integrity ok (142 tables), isolated restore ok; uploaded to OneDrive and
    independently downloaded with matching hash.
  - Production now at **81 migrations**, 0 foreign-key violations. Affected signed packet
    remains signed with 11/11 signatures and unchanged executed SHA-256; 0 structured
    authorizations, saved methods and preferences were created by this work.
- Production deployment `4e649d2b-c3de-4c00-b2af-2336292c3729` from source `c0cc2f3`
  succeeded; all four payment gates remained `true`. Served admin asset contains the new
  reconciliation/document controls; unauthenticated new document and reconciliation
  endpoints return 401; public home/admin return 200.
- GitHub Actions run `51845951950` for `c0cc2f3`: `validate` **success**, `browser`
  **success**.
