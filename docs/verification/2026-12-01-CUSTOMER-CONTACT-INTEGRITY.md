# Customer contact integrity, duplicate prevention and booking restrictions - 2026-12-01

## Scope

This record covers the owner-reported checkout-to-signing discrepancy, the authoritative
customer-contact correction, duplicate-submission audit, owner-controlled booking restrictions,
and the production data review. Production was investigated read-only. No existing customer,
booking, agreement, payment, gift or restriction record was edited or deleted.

## Confirmed root cause

The discrepancy was a **customer-contact precedence defect**, not telephone or email normalization.

The owner's repeated synthetic checkout identity resolved to one existing test customer created on
2026-11-20. That customer accumulated two primary emails and two primary phones during earlier test
submissions:
- old email `emailaddress@usa.com` and old phone `7777777777`;
- newer email `email.address@usa.com` and newer phone `8507777777`.

The current booking payload was correct (`email.address@usa.com`, `8507777777`), but the signing
packet was generated from the customer's contact rows. The queries ordered only by `is_primary` and
then the oldest creation time, so the older test values won. The signing request was also bound to
the older customer email. No normalizer removed the email period or the leading `850`; those were
pre-existing test-record values.

**Cross-customer exposure:** none was found. The affected customer, properties, booking requests and
signing requests belong to the same synthetic owner-test identity. No unaffected customer record was
found in the affected chain.

**Existing legal records:** two executed signing copies contain the older test phone value, and three
signing requests have a signer email different from the booking payload email. All are synthetic
test records. They were left immutable. A signed document must not be silently rewritten; owner
direction is required before creating a correction/re-signing outcome. There are zero pending
signing requests and zero customer-linked signing requests without a customer.

## Corrections

- A booking request's stored contact fields are now authoritative for its signing packet and signing
  display. Account contacts are a fallback for admin-created documents only.
- Signing signer identity prefers the current transaction email over the historical account email.
- Contact selection is deterministic (`is_primary`, then newest) and the booking payload overrides it.
- Each signing packet stores a contact snapshot. An unsigned reusable packet is voided and replaced
  when its transaction contact changes; signed content is never rewritten.
- Customer matching by telephone now requires a compatible supplied name. A shared telephone with a
  different name, or a telephone belonging to multiple customers, is ambiguous and never merges
  records. Email matching remains exact, preserving periods and plus-addressing.
- Customer contacts may now be shared across customers while remaining unique per customer. This
  supports spouses, family members and shared office contacts without identity merging.
- Contact inserts avoid creating additional primary contacts when a primary already exists.
- Public lead, checkout and booking-hold paths enforce active restrictions server-side and record a
  hashed attempt without storing the raw identifier.
- The admin **Restrictions** workspace supports email, phone, precise address/unit, and customer
  restrictions; temporary, permanent, manual-approval and online-prohibited types; expiration,
  internal reason, release, temporary administrative override, branch scope, confirmation and audit.
- The customer form has an explicit shared-contact allowance; it never merges the records.

## Duplicate prevention status

Existing protections were verified and retained: lead idempotency, atomic checkout-session claims,
booking-hold overlap protection, application fingerprint uniqueness per day, signing-packet reuse,
document-email idempotency, payment and receipt idempotency. The new signing contact snapshot closes
the unsigned-packet stale-contact gap. The permanent adversarial suite adds new contact, shared
telephone, unit, restriction and duplicate scenarios.

## Production review (read-only)

At review time: 14 customers; 20 properties; 21 appointments; 53 leads; 14 signing requests; 0
career applications. Findings:
- 3 customers with multiple primary emails; 2 with multiple primary phones.
- 0 active duplicate customer names, 0 shared normalized customer emails, 0 shared normalized
  customer phones (before the new schema), 0 customer/property appointment mismatches.
- 0 duplicate active booking requests for the same customer/date/start.
- 0 stale pending booking requests older than 30 days.
- 0 active or old unfinished checkout sessions.
- 0 customer-subject signing requests without a customer; 0 pending signing requests.
- 2 executed copies contain the old synthetic phone; 3 signer-email/booking-payload mismatches.
- 47 leads are already classified as test records; 1 customer is the synthetic `Your Name Here`
  record. No record was changed by this review.

## Database and recovery

Migration `0072_customer_contacts_and_booking_restrictions.sql` was applied after a verified D1
export. Pre-migration export: 71 migrations, 127 tables, 14 customers, 20 properties, 21
appointments, 3 invoices, 53 leads, 0 career applications, 13 signing requests, 0 foreign-key
violations, SHA-256 `dbbbbc15128da5799566379f933c793cb6e8f7b5e4328dc04cdb5f50ee4e4367`.
Post-migration: 72 migrations, 24 customer contacts preserved, 4 new restriction/contact-snapshot
tables, 0 restrictions, 0 foreign-key violations.

## Verification

- Unit suite: **1,259 tests, 1,258 pass, 1 pre-existing skip**.
- Browser suite: **295/295**.
- `astro check`: 0 errors.
- Production build: 41 pages; validation: 2,713 internal links, SEO, marketing registry, QR,
  checklist and GTM checks passed.
- Focused additions cover the reported contact precedence, shared telephones, unit-specific
  addresses, email punctuation/plus-addressing, restriction types/expiry/override/branch scope,
  hashed attempts, admin authorization/confirmation/audit, and public blocked submissions.

## Remaining limitations / owner decisions

- Existing signed synthetic copies are preserved. Any correction/re-signing is a separate owner
  decision.
- The owner test/demonstration mode is not implemented. Existing test classification already exists
  for leads, and records can be marked test in admin. A public demo bypass is not authorized.
- Email-inbound automation for direct applications remains unimplemented and is outside this change.
- Restricted submissions currently return the neutral message and do not create a lead/booking.
  Manual admin bookings remain available.
- The owner may wish to reconcile the 3 multiple-primary-email and 2 multiple-primary-phone customer
  records; no automatic cleanup was performed.
