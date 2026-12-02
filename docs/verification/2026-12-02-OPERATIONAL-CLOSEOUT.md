# Operational closeout, document reconciliation and commercial sales correction — 2026-12-02

## 1. Starting state and release identity

| Item | Value |
| --- | --- |
| Starting local branch | `production-safe` |
| Starting HEAD | `69de54f` |
| Starting `origin/main` | `40e8a72` |
| Starting `origin/production-safe` | `40e8a72` |
| Divergence | local `production-safe` was 8 commits ahead; `main` and `production-safe` remote were identical |
| Production D1 before this change | 76 migrations, 139 tables, 0 foreign-key violations |
| Migration added | `0077_document_packet_reconciliation.sql` |

The previous release (`e6eb93c`) was deployed with Wrangler and not pushed to GitHub. This
closeout retains that work, adds the owner's revised commercial and document decisions, and
reconciles `main` and `production-safe` through a normal fast-forward push.

## 2. Commercial sales model correction

Owner decision implemented: public commercial, church and property-management checkout is
withdrawn.

- `commercialTierConfig.facilityOnlinePaymentEnabled` is now `false`.
- `/api/estimate-checkout` still enforces the flag server-side and additionally requires the
  legacy `COMMERCIAL_CHECKOUT_ACTIVATED` value; production therefore fails closed regardless of
  the old Cloudflare variable.
- The facility form no longer contains Pay Now, a booking picker, a gift-code field, billing
  contact fields, a key-custody declaration or address-to-payment verification. It submits one
  **Request My Personalized Proposal** action.
- The public estimator now shows a **preliminary per-service planning range** plus an estimated
  monthly investment range for the selected frequency. The range is derived from the existing
  owner-configured range spread and never goes below the minimum-job floor when the calculated
  total is at or above it.
- Tier C remains a personal scope review with no number.
- The lead is still server-verified and persisted, and the owner notification now describes a
  facility proposal request rather than a booking or checkout.
- Commercial payment remains available through owner-issued invoice payment links and explicitly
  approved Net 15 arrangements. No automatic recurring card charging was introduced.

## 3. Document and packet reconciliation

Production packet inventory after migration 77:

| Packet | Status | Documents |
| --- | --- | --- |
| `customer.residential` | active | first-time/one-time residential |
| `customer.recurring` | active | recurring residential |
| `customer.deep` | active | deep cleaning |
| `customer.move_in_out` | active | move-in / move-out |
| `customer.str` | **activated** | 8 approved, 5 required |
| `customer.commercial` | active | 7 approved, 5 required + conditional key custody |
| `customer.church` | active | 7 approved, 5 required + conditional key custody |
| `customer.property_management` | active | 8 approved, 6 required + conditional key custody |
| `customer.specialty_addons` | **activated** | 5 approved, 5 required |
| `employee.onboarding` | **activated** | 10 approved, 9 required, 1 optional |

Retired empty starter shells (preserved, not deleted): `packet.first_time_customer`,
`packet.move_in_out`, `packet.recurring_residential`, `packet.residential_one_time`,
`packet.employee_onboarding`, and the previously archived `packet.commercial_client`.

Production verification:

- 10 active service packets.
- 0 active packets with no approved documents.
- 27 approved revision records are current/historical and no longer presented as pending
  approval; the only previously signed predecessor customer also signed the current version.
- 3 unreferenced draft revisions remain available in **Document Library → Drafts** (Residential
  Access Authorization revision 4, Move-In / Move-Out revision 3, Employee Nonsolicitation
  revision 3). They are not required by an active packet and do not block any service. The owner
  may publish or delete them from the library.
- The dashboard's "Agreements requiring action" count therefore reports those 3 draft decisions,
  not 30 false obligations.

## 4. Packet preview

The packet Preview action in **Documents & Agreements → Packets** now opens a dedicated,
functional preview dialog instead of writing to the hidden signature-composer pane.

The dialog:

- shows the packet name, code, version and approved/required counts;
- lists every applicable approved document with required/optional status;
- shows conditional documents as conditional (for example key custody when
  `access_authorization = yes`) without treating them as active requirements;
- renders the approved text in a branded print-ready iframe;
- provides per-document download links and a Print / Save PDF action;
- clearly labels a reusable service-packet preview as a template preview and a proposal packet as
  a customer-specific preview;
- creates no signing request, token, email, gate or audit record.

A new browser regression (`tests/browser/admin-packet-preview.test.mjs`) clicks Preview from the
Packets workspace and verifies the visible dialog, conditional document label, iframe content and
close behavior.

## 5. Administrative cleanup

- Removed the hardcoded **Legal Approval Register** panel and its local Windows path.
- Moved **Launch Demonstration** from the sidebar into **Settings & Audit → Demonstration Mode**.
  The existing owner-only, server-validated demonstration isolation is unchanged and re-tested.
- Removed the literal `\n` text defect below Customers in the sidebar.
- The Packets workspace now shows authoritative service packets by default, with inactive
  packets, proposal-specific signing packet copies and legacy starters placed in separate
  collapsed archive sections.

## 6. Commercial outreach delivery

Commercial Accounts retains the private sales asset library and adds explicit quick packets:

- Company Introduction;
- Capability Statement;
- Commercial Outreach Packet;
- Full Vendor Qualification Package.

Each quick packet selects only approved customer-facing PDFs. Internal inspection forms,
walkthrough forms, safety checklists, owner field guides and the industry-standards register are
never selected automatically. The server now treats any asset with `visibility = private` (and
`walkthrough_form` / `inspection_form`) as private, so it cannot be attached without the explicit
owner approval checkbox.

The owner can review and edit the recipient, subject, personalized introduction, attachment list
and branded email preview before the explicit confirm-and-send action. Delivery records remain in
`commercial_packet_deliveries`. The same packet workflow is reachable from Commercial Accounts,
a linked lead in Leads & Inquiries, and a customer file.

Proposal actions now include Preview Proposal, Prepare & Preview Signing Packet, Send for
Signature, Review Signing / Executed Copy, Activate Contract, Generate Invoice and Send First
Invoice Link.

## 7. Verification evidence

| Check | Result |
| --- | --- |
| Full unit suite | **1,288 tests: 1,287 pass, 0 fail, 1 pre-existing skip** |
| Focused documents/commercial/request tests | pass |
| `astro check` | 0 errors, 0 warnings, 11 pre-existing hints |
| Production build | 45 pages |
| `npm run validate` | 2,717 internal links, SEO, marketing registry, QR, GTM and checklist checks passed |
| Packet preview browser test | pass |
| Estimate engine browser tests | 10/10 pass |
| Demo mode browser tests | 2/2 pass |
| Document/commercial/mobile browser tests | 6/6 pass |
| Production D1 | 77 migrations, 139 tables, 0 foreign-key violations |
| Pre-migration export | `backup-out/pre-document-reconciliation-2026-12-02.sql`, 4,130,018 bytes, SHA-256 `76CAB902E565AA8C3705BBD2DF92BA9BC1D63A94843FDA2FECAEB961A990BB71` |
| Public commercial checkout | server denial test passes; readiness reports facility disabled |
| Private commercial asset | inspection/walkthrough documents require explicit approval |
| External provider consumption | No customer email, charge, signature, calendar write or real commercial transaction |

## 8. Deployment and remaining owner actions

| Item | Value |
| --- | --- |
| Final application commit | `ac5ae65` |
| `main` / `production-safe` | both at `ac5ae65`; no divergence |
| Production Cloudflare Pages deployment | `3773842d-1114-4d14-8a9c-62c0fff03f90` (branch `main`, source `ac5ae65`) |
| Live URL | `https://sparkling-standard.com` |
| `production-safe` CI | run `46938516257` success |
| `main` CI | run `46940942812` success; browser **298/298** |
| Live commercial page | new **Request My Personalized Proposal** CTA present; no booking picker, Pay Now or payment-guidance element |
| Live checkout readiness | `facilityEnabled:false`, policy `owner_confirmed_only` |
| Live facility checkout denial | HTTP 409 `commercial_checkout_disabled` |
| Live admin asset | `index.astro_astro_type_script_index_0_lang.ar7hN9cZ.js`, identical to the verified local build |

Owner-side Cloudflare action: the legacy `COMMERCIAL_CHECKOUT_ACTIVATED` Pages environment
variable is no longer needed. Set it to `false` or remove it. The shipped code already disables
public commercial checkout independently of that variable.

Owner actions still required:

1. Review the three optional draft revisions in Document Library → Drafts; publish or delete them.
2. Upload the genuine general liability and workers' compensation certificates and decide on the
   janitorial bond before using those claims in vendor packets.
3. Confirm the proposed quality response targets and inspection frequency.
4. Complete each commercial proposal's transaction-specific identity, scope and billing fields.
5. Keep automatic recurring card charging inactive.
6. Do not claim attorney review of legal templates.
