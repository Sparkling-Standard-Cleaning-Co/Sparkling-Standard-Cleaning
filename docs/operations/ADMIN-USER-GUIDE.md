# Admin Operations Console — owner manual

**For:** the owner and any invited manager, finance user, or cleaner
**Console:** <https://sparkling-standard.com/admin/>
**Last verified against production:** 2026-10-30
**Production checkpoint:** `d9c025a` (admin code `cbd4b96`, Cloudflare deployment
`52d1f15a-c133-4099-95a8-732555fa5ed3`)

This guide describes the console that is actually deployed. Where a capability is built but
switched off, it says so plainly. Nothing in this guide should be read as an instruction to enable a
financial gate.

---

## 1. What the console is

The console is the private business system behind the public website. It is separate from the public
site and is protected by an account, a password, an optional second factor, CSRF tokens and
server-side permission checks.

It covers:

- customers, contact details, properties and notes;
- website inquiries (leads), their delivery status and follow-up status;
- reservation requests, appointment records and team assignment;
- recurring cleaning plans;
- invoices, payments, credits and refunds;
- gift certificates (the existing register remains authoritative for adjustments);
- reports and audit history.

It does **not** replace:

- the public website's estimate and request forms;
- the Stripe dashboard;
- the Google Calendar itself;
- Gift Certificates inside the Finance workspace (the standalone `/gift-admin/` sign-in is retired and redirects to `/admin/?view=gift`).

### What is deliberately disabled

- Live administrative Stripe charging and refunds are gated by server environment flags. Unless the
  owner turns those flags on after sandbox verification, the console returns
  `stripe_refunds_disabled`, `saved_cards_disabled` or `off_session_disabled`. Treat those messages
  as the system protecting you, not as a bug.
- Customer agreement e-signature is not active. The only active transactional acceptance is the
  website Terms checkbox.
- Automatic booking confirmation only applies to a **complete paid booking** that passes every
  server check (payment, address, required photos, requested time and resource availability).

---

## 2. Signing in

1. Open <https://sparkling-standard.com/admin/>.
2. Enter the owner email address and password.
3. If two-step verification is enabled, enter the current authenticator code or a recovery code.

A session lasts up to 8 hours. Sign out from the sidebar when you finish on a shared computer.

### Forgot Password

1. On the sign-in form, choose **Forgot Password?**
2. Enter the email address for your administrator account.
3. Choose **Send Reset Link**.
4. The page always shows the same confirmation, whether or not the address belongs to an account.
   This prevents strangers from discovering who has an account.
5. Open the email and choose **Choose a new password**. The link is single use and expires in 30
   minutes.
6. Set a password that is at least 8 characters and includes at least one special character.
7. Sign in with the new password. All previous sessions are signed out.

If the link says it is invalid or expired, request a fresh one. Requesting a new link invalidates
any earlier unused link for that account. If the email does not arrive, check spam and confirm the
address with the owner. Do not send reset links or passwords by text message.

### Password rules

- Minimum 8 characters.
- At least one special character (for example `! @ # $ %`).
- No uppercase, lowercase, number or multi-class requirement.
- Longer passwords and passphrases are allowed.

The same rule applies to owner enrollment, invitations, resets and password changes.

### Changing your password

1. Open **Settings & Audit**.
2. Under **Your security**, use **Change password**.
3. Enter your current password, the new password, and confirm it.
4. Save. Your other sessions are signed out; the current session stays valid.

### Two-step verification (MFA)

1. Open **Settings & Audit**.
2. Under **Your security**, choose **Set up authenticator**.
3. Add the displayed secret to your authenticator app, or open the authenticator link.
4. Enter the current 6-digit code and enable.
5. Save the one-time recovery codes shown. They are displayed once.

To disable MFA you need both your password and a current authenticator code. Do not disable MFA
unless you have a recovery plan.

---

## 3. Roles and permissions

| Role | Can do |
| --- | --- |
| Owner | Everything, including administrator management, settings and audit |
| Manager | Leads, customers, booking confirmation and job administration; no administrator management |
| Finance | Read customers and leads; read and write finance; no customer or job editing |
| Cleaner | Read bookings and jobs; update job status and checklists; no customer, finance or lead access |

Branch scope is enforced server-side. A user assigned to a branch only sees records for that branch.
The owner sees all branches. Client-side filters narrow what is shown; they never widen what the
server allows.

### Inviting a manager, finance user, or cleaner

1. Open **Settings & Audit**.
2. In **Administrators**, enter the email address.
3. Choose the role and, if needed, the branch.
4. Choose **Create invitation**.
5. If email delivery succeeds, the invitation is sent. If not, a private one-time link is shown;
   deliver it directly to the intended person. It expires in 72 hours and works once.
6. The invited person opens the link, sets a name and password (8 characters plus one special
   character), and is signed in.

### Disabling access

In **Administrators**:

- **Disable** stops sign-in and deletes that user's sessions.
- **Revoke sessions** signs the user out everywhere without changing the account.
- **Reset password** issues a one-time reset link and emails it to the account address.

The last active owner cannot be disabled or demoted.

---

## 4. The daily workflow

### 4.1 Overview

Shows counts for customers, open leads, pending requests, upcoming appointments, active gifts and
failed lead deliveries, plus recent inquiries. Start here each morning.

### 4.2 Leads & Inquiries

Every website form submission is stored as a lead with its delivery status.

1. Filter by status or search by name, reference or address.
2. Open **View request** to read the submitted details.
3. Change the status to contacted, quoted, converted, lost or archived, then **Save**.
4. If delivery failed, choose **Retry email**.

Lead status is a follow-up record. It does not schedule or charge anything.

### 4.3 Calendar & Requests

Two lists:

- **Pending reservation requests** — customer requests awaiting a decision.
- **Upcoming appointments** — appointments recorded in the database.

To confirm a pending request:

1. Check the customer, property, requested time and reference.
2. Choose **Confirm**.
3. The server rechecks availability and creates the calendar event. The appointment record and the
   calendar event ID are stored together.
4. If the slot is no longer available, the system refuses and reports a conflict. Offer the customer
   another time; never force a confirmation.

To decline, choose **Decline**. Nothing is charged.

### 4.4 Customers

1. Search by name, email or phone.
2. Choose **New customer** to create a profile. First or last name (or company) is required.
3. Open a customer to see properties, notes, requests, estimates, appointments, invoices and signed
   payment authorizations.
4. Use **Add a property** for each service address and record access notes.
5. Use **Edit customer** to update contact details, notes summary, do-not-contact and marketing
   consent.

Do not store payment card numbers, passwords, government IDs or medical information in notes.

### 4.5 Recurring Plans

1. Choose the customer and property.
2. Choose weekly, every two weeks, or monthly.
3. Set the first visit date and the ongoing base cleaning price per visit.
4. Create the plan.
5. Open **Edit schedule & recurring pricing** to change frequency, base price, window, start time,
   intended future start date, base duration, crew size, optional assigned crew or status, then
   **Save schedule**. Leave all crew checkboxes unchecked for automatic roster assignment, or
   select exactly the crew size. Existing signed prices and issued invoices are not rewritten. A
   base-price-only save works even while a stale historical start date needs attention; the
   confirmation explains that scheduling still needs review.
6. In **Add recurring item**, add each recurring add-on (for example a vehicle interior refresh)
   with item name, optional service code, quantity, unit price, duration per item and tax
   treatment. The plan shows base + add-ons = total per visit. Add-on duration is added to future
   visits automatically. **Remove add-on** affects future visits only and preserves its history;
   existing confirmed appointments keep their previous time, duration and billing snapshot.
7. For an unresolved add-on, choose **Taxable** or **Exempt** and click **Set tax treatment**, or
   use **Resolve visit tax treatment** in the unresolved-visit warning. This changes tax metadata
   only, never prices or scope, and is required before invoicing or collecting an affected visit.
8. Change status to active, paused, cancelled or completed as needed, then **Save**.

Remember the published rule: a new recurring residential arrangement requires a Deep Cleaning as the
first visit. The console records the plan; it does not waive that rule.

**Recurring plan health**

- **Fully scheduled** means every eligible occurrence in the current rolling window has an
  appointment, or was deliberately cancelled/completed by the owner.
- **Awaiting scheduling window** means the next intended date is beyond the rolling window; it is
  deferred and will become eligible on a later daily run. This is not a failure.
- **Needs attention** or **Partially scheduled** shows the exact persisted reason, such as
  `property_coordinates_invalid`, `property_location_missing`,
  `past_start_unscheduled`, `fully_booked`, or `calendar_auth_failed`.
- If a plan's start date is in the past without an occurrence, open **Edit schedule & recurring
  pricing**, choose the next intended future service date and save. The system does not silently
  move the recurrence anchor. Past visits, invoices and payments remain unchanged. Saving the old
  past date returns an actionable message instead of a generic HTTP 409, and saving only the base
  price preserves the plan while still showing that scheduling needs attention.
- Correct missing/invalid property coordinates under the customer's **Edit property** form, then
  use **Retry sync**. Geocoded coordinates are persisted so later runs do not repeat the lookup.
- Failed address lookups are rate-limited across worker runs: the first retry waits about six
  hours, then one day, then three days, and persistent failures are retried no more than weekly.
  Inside a retry window the plan reports `geocoder_backoff` without consuming another lookup.
  Saving the property resets the retry state so the corrected address can be attempted promptly.
- Acknowledging a dashboard alert does not resolve the plan. Resolve it only after the plan is
  fully scheduled or the owner explicitly accepts the remaining exception.

### 4.6 Jobs & Team

- Each job shows the date, reference, customer, address and assigned crew.
- Change the job status (pending, confirmed, in progress, completed, cancelled, no-show) and save.
- Assign a cleaner from the team list.
- Open **Checklist** to view or create the job checklist and tick items as they are completed.
- Add team members with **Add team member**.

### 4.7 Invoices & Payments

**Create an invoice**

1. Choose the customer.
2. Enter a description, amount and due date.
3. Create the invoice.

**Record a cash, check or external payment**

1. Open the invoice.
2. Choose the payment method and amount.
3. Record it. The balance updates and the payment is stored with an idempotency key.

**Record a refund**

1. Open the invoice and find the payment.
2. Under **Record refund**, enter the amount and reason.
3. This records an internal refund against the payment and adjusts the balance. It does not move
   money at Stripe.

**Credits** are created against a customer through the finance API and appear in the customer
history. Use them for verified overpayments or goodwill adjustments.

**Stripe payment link** — available only when the administrative billing gate is enabled. It creates
a Stripe Checkout session for the invoice balance. Until the owner enables the gate, the button
does nothing except report that billing is disabled.

**Execute Stripe refund** and **Charge saved card after service** require the corresponding server
gates and a password step-up. They are disabled until the owner authorizes them after sandbox
verification.

**Billing & Payments workspace**

Open the customer and use **Billing & Payments**. The workspace shows:

- Billing profile (billing name, billing email, billing address, customer ID, branch, financial
  party, Stripe association), outstanding balance and recurring service plans.
- Saved payment methods with brand, masked last four digits, expiration, billing name, default
  status, active/expired/removed/unavailable status and authorization readiness.
- Structured payment authorizations with kind (one-time or recurring), frequency, status, maximum
  per charge, covered service/property, collection timing, expiration, linked card, consumption
  history and signed document text.
- Executed signed document packets, automatic-payment readiness, outstanding invoices, recent
  payments and invoice/receipt entry points.
- Primary actions: **Charge card**, **Collect invoice payment**, **Add payment method / Add another
  payment method**, **Manage payment methods**, **View authorizations**, **Request authorization**,
  **Enable / disable automatic payments**, and **View invoices, payments & receipts**.

**Create or request a payment authorization**

1. In **Request payment authorization**, choose authorization type. **One-time** permits one charge
   up to the maximum. **Recurring** requires a linked recurring plan, matching frequency, first
   eligible charge date, expiration date and per-charge maximum, and remains reusable only for
   scheduled completed visits under that plan until revoked or expired.
2. Choose the covered service, property (matching the plan), collection timing, expected amount and
   maximum authorized per charge.
3. Create the signing link and send it to the customer. The customer signs before a card is saved;
   signing does not save a card or charge the customer.
4. The structured authorization is stored separately from the signed packet document. A signed
   card never authorizes a charge by itself; the signed structured authorization, maximum, service,
   property, timing, validity and card must match.
5. **Revoke authorization** records revocation immediately and blocks any later collection under
   that authorization. Signed documents, payments and receipts remain preserved.

**Add or manage saved payment methods**

- **Add payment method** creates a secure Stripe-hosted setup link for this customer. Open or send
  the link; the customer enters card details only on Stripe's hosted page. No card number or CVV is
  stored in Sparkling Standard.
- Multiple cards can be saved. Each card displays only brand, last four digits, expiration and
  billing name. **Set default** changes the default card only; it never authorizes a charge.
- **Remove card** marks the card removed without deleting historical payments, receipts,
  authorizations or audit evidence.
- Card selection for a charge always uses the saved-method record and authoritative provider
  identifier, verified server-side against the customer; never select a card by its last four
  digits.

**Charge card (manual authorized one-time charge)**

1. Choose **Charge card** (new amount) or **Collect invoice payment** (existing outstanding
   invoice).
2. Select an active saved card and an active structured authorization.
3. Enter charge details:
   - Existing invoice: the server uses the invoice's authoritative remaining balance and never
     permits editing the finalized invoice total.
   - New amount: enter service, description, service date, property, optional related appointment
     and optional tax amount/label. A corresponding itemized invoice is created for the charge.
4. Choose **Preview charge**. The server displays customer, selected card, service, subtotal, tax,
   adjustments, total, invoice relationship, authorization scope/limit and whether the charge is
   permitted. Resolve any listed restrictions before continuing.
5. Confirm the exact amount and selected card, enter your password and confirm. Finance write
   permission, CSRF protection, password reauthentication and MFA step-up where applicable are
   required.
6. The result displays **Succeeded**, **Processing**, **Requires customer action**, **Declined**,
   **Failed**, or **Outcome uncertain — reconciliation required**. Never treat a submitted request
   as paid until the provider result is reconciled. An uncertain outcome blocks new charges against
   that invoice until reconciled through the webhook or **Reconcile outcome**.
7. A manual charge never marks an appointment completed. A repeated confirmation uses one
   idempotency key and cannot create duplicate invoices or charges. For a recurring authorization,
   the charge must match the linked plan and a completed appointment for that plan; the same
   completed visit, including a supplemental invoice, cannot be charged twice and a second visit
   inside the authorized frequency interval is rejected.

**Unresolved recurring add-on tax treatment**

Before creating a completed-visit invoice or collecting payment, resolve any unresolved add-on
tax treatment in **Admin -> Recurring Plans**. The plan card lists affected visits and offers
**Taxable** / **Exempt** choices. The server blocks invoice finalization
(`recurring_addon_tax_unresolved`) and collection until resolved. Resolving changes only tax
metadata; prices, quantities, descriptions, durations and the original appointment snapshot stay
unchanged.

**Automatic payments control (separate from manual charges)**

The Customer File shows actual readiness: **Automatic payments** ON/OFF, **Authorization**
(Verified / Unverified / Revoked / Expired / Used), **Payment method** (Available / Missing /
Requires action) with brand and last four digits only, applicable service/property scope, last
payment result and outstanding invoice status.

- **Enable automatic payments** requires finance write permission, a verified active **recurring**
  structured authorization linked to an active saved payment method for the same customer, valid
  scope and an unexpired authorization. A one-time authorization, signed packet, payment receipt or
  generic document without required structured values is not sufficient. The server lists the
  exact missing prerequisite.
- Enabling records the preference only. It does **not** charge the customer, collect outstanding
  invoices, or create a Stripe subscription. Existing outstanding invoices stay unpaid until a
  separate authorized collection action or manual payment.
- **Disable automatic payments** immediately blocks future automatic initiation before any new
  provider submission. It does not cancel the recurring cleaning plan, delete invoices, revoke the
  signed authorization, delete saved payment methods, refund payments, or block separately
  authorized manual card charges and manual invoice payments.
- **Manual charges are independent of the automatic-payment preference.** Turning automatic
  payments OFF does not block a separately authorized one-time manual card charge, which still
  requires valid authorization, active card, scope, deployment gate, password and step-up.
- A payment already submitted or processing is shown as such. Disabling automatic payments does not
  cancel an in-flight payment; wait for the processor result or reconcile an uncertain outcome.
- Deployment gates (`ADMIN_STRIPE_SAVED_CARDS_ENABLED`, `ADMIN_STRIPE_OFF_SESSION_ENABLED`,
  `ADMIN_STRIPE_AUTOMATIC_COLLECTION_ENABLED`) control card setup, off-session charging and
  automatic collection. The workspace shows all three current gate states; enabling a customer
  preference alone does not activate a deployment gate. The owner explicitly approved enabling all
  three production gates on 2026-12-25 after a verified encrypted backup and readiness inspection.
- **Automatic collection requires explicit authorization and preference.** A newly finalized
  itemized invoice for a completed recurring visit can trigger one idempotent automatic collection
  attempt only when the explicit `ADMIN_STRIPE_AUTOMATIC_COLLECTION_ENABLED` gate is enabled in
  addition to the saved-card/off-session gates, verified recurring authorization, preference ON,
  active saved card, completed plan occurrence and resolved tax snapshot. It never triggers from
  schedule generation, old invoices or a one-time authorization, and it never creates a Stripe
  subscription. No existing customer was opted in or authorized by enabling the deployment gates.

**Viewing executed signed documents**

In the Customer File, **Executed signed documents → View signed documents** opens the
Documents & Agreements workspace at the signing request. The request detail shows the
original packet versions, each signature/signer, signed timestamp, signature status,
document hash and consent version, plus the execution and signature audit trail. Use
**Preview signed document** for an individual signed document, **Preview executed PDF** to
open the retained packet PDF in a new tab, and **Executed copy PDF** / **Download signed
PDF** to download it. If the retained PDF cannot be read, the system falls back to a PDF
rendered from the immutable executed snapshot or the stored executed text, labels the
source, and reports a descriptive error when no executed copy exists. Previews never edit,
regenerate or replace the signed original. All routes require owner/manager access and
branch scope.

**Reconciling existing signed payment authorizations and Stripe cards**

1. Open the Customer File → **Existing signed authorizations & Stripe saved cards**.
2. **Review signed authorizations** compares each executed payment authorization document
   against the selected recurring plan and collection timing. It reports exactly which
   required terms are present or missing (customer, property, service, frequency,
   per-charge maximum, collection timing, expiration and first eligible charge date).
3. **Verify & link existing signed authorization** is available only when the executed
   signed document explicitly states all required terms for the active plan. Linking
   preserves the original source signing request, signature, execution date and SHA-256,
   creates a structured authorization referencing that evidence, and never changes the
   customer's automatic-payment preference or enables automatic collection.
4. When terms are missing or differ (for example a generic template without stated values,
   or an old frequency/price), the workflow offers **Prefill revised authorization
   request** instead. No duplicate signature request is created or sent automatically;
   confirm the per-charge maximum and expiration, then choose **Create signing link**.
5. **Inspect Stripe saved cards (read-only)** verifies the linked Stripe Customer and lists
   card methods already attached to that customer, plus historical successful payments.
   Historical payments are never treated as saved-card consent or recurring authorization.
   An eligible attached card can be imported with **Reconcile this existing Stripe card**
   (step-up protected, provenance recorded, no charge). If none is eligible, use **Add
   payment method (Stripe-hosted)**. A linked authorization awaiting a card offers
   **Open hosted card setup**.

### 4.8 Gift Certificates

The console shows gift totals and certificates. Details, resend, redemption, Stripe refund and void
actions are performed in Finance - Gift Certificates and recorded in the existing gift register.
Financial actions require your password.

### 4.9 Reports

Shows customer counts, lead/job/recurring/invoice counts, monthly collected revenue, gift activity
and payment mix. These are operational summaries, not accounting statements.

### 4.10 Settings & Audit

- **Your security** — MFA, password change, sign out other sessions.
- **Administrators** — invitations, reset, disable/enable, revoke sessions.
- **Sessions** — recent sessions for your account.
- **Audit history** — who did what, when, and whether it succeeded.

---

## 5. Booking request management

Every row in **Calendar & Requests** has an **Open** action, including legacy and unlinked
requests.

### What the detail shows

Reference, requested date/time, status, customer and contacts (when linked), service address,
service type, estimate/price, condition and frequency, extras, notes and access instructions,
calendar event ID, appointment reference, the raw imported payload, the audit trail, and every
customer email logged for that request.

Nothing is invented. An imported legacy request shows exactly what exists and labels the customer
as **Not linked**.

### Possible duplicates

If another pending request has the same location and a nearby time, the detail shows a
**Possible duplicate requests** warning. The system never merges, deletes or guesses which one is
correct. A manager reviews and decides.

### Linking a customer

- **Link Customer** ? search the existing customer list and choose the correct property.
- **Create and Link Customer** ? create a verified record with a name, contact details and address.
  Duplicate email/phone contacts are rejected by the existing CRM rules.

The original R2 references, quote references and request history are preserved.

### Actions

| Action | What happens |
| --- | --- |
| **Accept / Confirm Booking** | Revalidates availability, creates the Google Calendar event, then creates the D1 appointment. Only after both succeed is the branded confirmation email sent. |
| **Propose This Time** | Revalidates the new slot, updates the request as a **proposal** (not confirmed) and emails the customer to agree. |
| **Decline Request** | Releases the hold, marks the request declined with an optional reason, and can email the customer. |
| **Reschedule Appointment** | Updates the existing calendar event and D1 appointment, then emails the customer. |
| **Cancel Appointment** | Deletes the calendar event, marks the appointment cancelled, releases the request and can email the customer. |
| **Resend last customer email** | Retries the logged email without changing the booking. |

Email outcomes are recorded in the request detail. A failed email never changes the booking
status, and a sent email never proves a booking.

### Seven-day board

The top of **Calendar & Requests** shows the next seven days with job counts, crew counts and the
first/latest appointment. Later confirmed appointments remain in the appointments table below; the
board does not invalidate them.

## 6. Timekeeping and the employee portal

The employee portal lives at <https://sparkling-standard.com/employee/>. The complete guide is
`docs/operations/EMPLOYEE-PORTAL.md`.

From **Admin ? Timekeeping**, the owner or manager can:

- choose a Monday?Sunday workweek;
- review compensated hours, rest breaks, meals, overtime and preliminary gross pay;
- see open shifts and missing clock-outs (14 hours or more);
- correct any interval with a mandatory reason (the previous values are preserved);
- approve or decline employee correction requests;
- inspect location verification for clock events (status, accuracy, map link);
- export the week as CSV;
- invite a cleaner and link the account to the team-member roster;
- the owner can update dated pay rates ($18 regular, $22 lead, $25 solo).

Rest breaks are paid. Fully relieved meals are unpaid unless a manager corrects them. The portal
never deducts a lunch automatically and never stops paid time because a phone left a job site.

## 7. Gift certificate management

**Admin ? Gift Certificates** reads the existing R2 gift ledger; it does not create a second
ledger.

- Search by code, purchaser, recipient or email; filter by active, scheduled, fully redeemed,
  refunded or voided.
- **Details** shows purchaser and recipient contact, original value, redeemed and remaining value,
  valid-from date, activation state, issue date, Stripe session reference, the message, and the
  full redemption/refund/void history.
- **Redeem** and **Void** use the existing secure register actions and require your password.

### Applying a gift to an invoice

1. Open the invoice.
2. Choose **Apply Gift Certificate**.
3. Enter the code and the amount to apply (defaults to the balance).
4. Re-enter your password.
5. The gift ledger is debited and the invoice balance is reduced exactly once.

A $150 certificate applied to a $230 cleaning can take $90, leaving a $60 gift balance and $140
due. The same redemption reference cannot credit the invoice twice on a retry. The invoice payment
appears as an external payment with gift metadata; the gift ledger remains authoritative for the
gift balance.

## 8. Google Calendar

The booking calendar is **Sparkling Standard - Bookings** in `America/Chicago`. The production
status endpoint reports the connection as configured, connected and readable.

- Confirming a request writes the event and stores its ID.
- Cancelling or declining releases the booking and deletes the event when one exists.
- Rescheduling updates the existing event rather than creating a second one.
- Re-confirming an already confirmed request returns the same event (idempotent), so a double click
  cannot duplicate a job.

Do not edit the calendar's time zone, share it publicly, or create a second booking calendar. If the
console reports `calendar_confirm_failed` or `booking_admin_not_configured`, stop and report it;
no appointment record is created when the calendar write fails.

---

## 9. Stripe and money safety

- Public **Pay Now** on the website is separate and remains operational in live mode.
- The console's administrative charging features are gated and currently disabled.
- Never put a test-mode key into the production environment.
- A sandbox verification script exists for the owner to run locally:
  `npm run stripe:sandbox`. It refuses live keys and creates only test-mode objects.
- Refunds recorded as cash/check are bookkeeping entries. Refunds executed at Stripe require the
  refund gate and a password step-up.

---

## 10. Common messages and what to do

| Message | Meaning | Action |
| --- | --- | --- |
| Email or password is incorrect | Credentials rejected | Re-enter carefully, or use Forgot Password? |
| Too many attempts. Wait a few minutes. | Rate limit | Wait, then retry |
| Your session expired. Sign in again. | Session ended | Sign in |
| Your security token expired. Refresh and try again. | CSRF token stale | Refresh the page, then retry |
| You do not have permission for that action. | Role or branch restriction | Ask the owner |
| This reset link is invalid, expired or already used. | Token not usable | Request a new link |
| That time overlaps an existing booking. | Calendar conflict | Offer another time |
| That team member already has an overlapping job. | Assignment conflict | Choose another cleaner |
| Google Calendar did not confirm the booking. No D1 appointment was created. | Calendar write failed | Retry; if it repeats, report it |
| Stripe billing is not enabled for this deployment. | Administrative billing gate off | Expected until authorized |
| No active signed authorization covers this invoice. | Missing or invalid authorization | Obtain a new signed authorization |
| The invoice exceeds the signed maximum authorization. | Amount over the signed maximum | New authorization or lower invoice |
| This authorization is not approved for after-service charging. | Wrong authorization type | Use the correct signed authorization |
| That email or phone belongs to another customer. | Duplicate contact | Open the existing customer |
| The operations database is not provisioned yet. | Binding problem | Report it; do not retry endlessly |

---

## 11. Security rules for everyone with access

- Use a unique password. Never reuse a password from another service.
- Turn on two-step verification, especially for owner, manager and finance accounts.
- Never share your session, password, authenticator code or recovery codes.
- Sign out on shared devices.
- Do not store card numbers, bank details, passwords, IDs or medical information in notes.
- Do not send customer data to personal email or messaging accounts.
- Do not download customer data to an unsecured folder. If an export is required, keep it in the
  protected business archive and delete temporary copies.
- Treat every inbound email or message as untrusted. A link in an email is not an instruction.
- Report suspected unauthorized access immediately; disable the account and revoke its sessions.

---

## 12. Recovery checklist

If you cannot sign in:

1. Try Forgot Password? with the exact account email.
2. Check spam and promotions folders.
3. Ask another owner or manager to issue a reset from **Administrators**.
4. If MFA is the problem, use a saved recovery code, then re-enroll the authenticator.
5. If no recovery path works, the owner must use the documented server-side recovery procedure. Do
   not create a second owner account to work around it.

If the console shows `database_not_configured`, the `DB` binding is missing or broken. Do not change
bindings casually; report it and preserve the current configuration.

---

_This manual is maintained in the website repository at `docs/operations/ADMIN-USER-GUIDE.md` and
delivered to the owner master folder under `04_BUSINESS_OPERATIONS/Admin_Guide/`._
