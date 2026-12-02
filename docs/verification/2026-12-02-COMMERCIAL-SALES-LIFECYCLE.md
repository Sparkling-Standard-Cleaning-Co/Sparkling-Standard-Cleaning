# Commercial sales lifecycle and packet delivery ? 2026-12-02

## 1. Release identity

| Item | Value |
| --- | --- |
| Repository branch | `production-safe` |
| Application commit | `a3d15ad` (application code; the `a199a80` release plus a one-string schedule-title cleanup) |
| Packaged commit | `a3d15ad` |
| Production deployment | Cloudflare Pages deployment `https://91d0793c.sparkling-standard-cleaning.pages.dev` (branch `main`, live at `https://sparkling-standard.com`) |
| Migration | `0076_commercial_sales_lifecycle.sql` |
| Production D1 | 76 migrations, 139 tables at final verification (including Cloudflare internal metadata), 0 foreign-key violations |
| Private R2 assets | 14 completed commercial PDFs under `commercial-assets/` in `sparkling-standard-documents` |

This release was deployed with Wrangler from the verified local build after the full local validation. It was **not pushed to GitHub**, so there is no new GitHub CI run. The deployed asset identity was verified live (`index.astro_astro_type_script_index_0_lang.hEWR6GyF.js`), and the live admin bundle contains the new commercial fields and packet-delivery controls.

## 2. P0 paperwork approval queue

**No new legal-document approval is required for the nine documents in the commercial, church and property-management packets.** The production registry contains the corrected, owner-approved `2026-11-23.customer-release.v1` versions:

| Document | Template ID | Status |
| --- | --- | --- |
| Core Cleaning Service Terms | `doc_3e060524-7b3b-45e3-8140-cb979e2e3bbb` | Approved, owner-approved |
| Commercial Cleaning Service Agreement | `doc_4c818a7e-1ee6-4c28-9461-a8d5dd17399e` | Approved, owner-approved |
| Commercial Key Custody and Access Authorization | `doc_14d41a20-620c-4379-ac1a-1636cb078d27` | Approved, owner-approved |
| Church and Facility Cleaning Agreement | `doc_20cfb6df-c5ca-4528-b214-c8dfb2f4ea0e` | Approved, owner-approved |
| Property Manager / Real Estate Master Service Agreement | `doc_c355d373-c422-47ee-88be-3e9624a9cc51` | Approved, owner-approved |
| Cancellation and Rescheduling Terms | `doc_e026baf8-9a42-4dbd-9a0a-2bd7a68b7084` | Approved, owner-approved |
| Electronic Signature and Records Addendum | `doc_c86c0581-3ee0-47aa-b5d0-b38c54f53c37` | Approved, owner-approved |
| Additional Service and Add-On Authorization | `doc_2810e4df-1628-4e8c-b3fd-c5e22a214a2e` | Approved, owner-approved |
| Customer Photo and Marketing Consent | `doc_f566f763-6219-4a1c-93af-51cef631451e` | Approved, owner-approved |

The packet activation is a configuration action, not a new document approval. The legacy `packet.commercial_client` shell was an empty packet and was deactivated; it was never a legal document. The corrected documents are owner-approved, **not attorney-reviewed**. No attorney review is claimed.

## 3. Packet architecture resolved

- `customer.commercial`, `customer.church` and `customer.property_management` are now **active**.
- `packet.commercial_client` was the active empty legacy shell; it is now **inactive** and cannot satisfy enforcement.
- `resolveBundle` already refuses active bundles with no approved documents.
- `evaluateDocumentGate` now fails closed for commercial, church and property-management customer checkout when no approved packet is available. An empty or missing packet cannot silently satisfy the gate.
- The commercial key custody document is required only when `access_authorization=yes`; otherwise it is filtered out as conditional.
- The Customer Photo and Marketing Consent and Additional Service/Add-On Authorization remain optional.
- The inactive saved-payment authorization was removed from the property-management packet composition.
- Historical signed agreements and retired templates were not deleted or rewritten.

## 4. Proposal automation and identity fields

`commercial_proposals` now stores:

- `service_type` (`commercial`, `church`, `property_management`);
- `legal_business_name`;
- `signer_name` and `signer_title`;
- `billing_contact_name`, `billing_contact_email`, `responsible_payer`;
- `facility_contact_name`, `facility_contact_email`, `facility_contact_phone`;
- `payment_arrangement` (`pay_now` or `net_15`) and `access_custody`;
- `invoice_arrangement_status` and approval evidence.

The proposal editor pre-fills standard terms from the approved library reference (`standardCommercialTerms`) and the server also applies the default when the field is empty. The owner no longer writes standard commercial terms from scratch. The full approved legal wording is delivered by the per-proposal signing packet, not duplicated into the proposal field.

The generated commercial facility schedule is transaction-specific and includes the legal business name, authorized representative and title, billing contact, responsible payer, day-to-day facility contact, facility address, scope, frequency, schedule, price, tax, payment arrangement, access arrangements, supplies/consumables, special requirements and exclusions. A material revision creates a new schedule version and removes the superseded schedule item from the bundle; the prior approved template is retained.

`property_contacts` and `signing_request_contacts` now have a `title` field, and the signing request contact snapshot stores the signer title.

## 5. Admin packet delivery

- New private asset library: `commercial_sales_assets` and `/api/admin/commercial-assets`.
- Owner-only upload, list, preview, download and archive of PDFs.
- Marketing assets are visible to the packet sender; private vendor documents require an explicit approval checkbox before they can be included.
- New Commercial Accounts panel: **Sales packets and vendor documents** with customer/prospect selection, packet category, recipient email, personalized introduction, PDF selection, preview and explicit confirm-and-send.
- Delivery records: `commercial_packet_deliveries` with recipient, packet kind, asset list, subject, introduction, provider status, provider id, error code, send time and audit.
- The 14 completed commercial PDFs were uploaded to the private R2 bucket and registered in D1.
- The email body is branded and the attachments are the selected PDFs. The owner must confirm before sending; no unsolicited mass email was sent.
- Email is sent through the existing Resend configuration. No new paid provider was added.

## 6. Commercial checkout and Net 15

- `facilityOnlinePaymentEnabled` is now `true` in the feature configuration.
- The public facility form now collects authorized-representative title, billing email, authorization acknowledgment and key-custody choice.
- A facility checkout is accepted only when the server verifies the exact Tier A amount, address, tax, hold, restrictions, legal packet and signatures.
- The document gate creates a per-request bundle from the active approved packet plus the generated facility schedule. The customer signs the required packet, then resumes the same checkout through the existing durable checkout intent. Stale or superseded unsigned documents are not reused.
- Tier B/C and owner-created proposals continue through the written proposal and signing path. The contract can be created after acceptance, and the owner can generate the first invoice and send the secure invoice payment link from the commercial contract row.
- Net 15 arrangements require an explicit owner approval (`Approve Net 15`) before contract invoices can be generated. The contract records `invoice_arrangement_status`; invoice generation rejects `requested` and `declined` arrangements.
- No automatic recurring card charging was introduced.
- No credit limit, late fee or interest was invented.

## 7. Checkout activation gate

Public commercial checkout is implemented but **not activated in production yet**. The live readiness endpoint returns:

`enabled: false, facilityEnabled: false`

The server requires `COMMERCIAL_CHECKOUT_ACTIVATED=true` in addition to the Stripe/webhook/ledger readiness checks. This is deliberate: no Stripe test-mode acceptance was possible because the environment contains no test-mode secret key, and real charges require separate owner authorization.

After the owner completes the Stripe test-mode acceptance, the exact activation action is to set the Cloudflare Pages secret/variable `COMMERCIAL_CHECKOUT_ACTIVATED=true` and redeploy the verified build. No code change is required.

## 8. Verification evidence

| Check | Result |
| --- | --- |
| Full unit suite | **1,285 tests: 1,284 pass, 0 fail, 1 pre-existing skip** |
| Targeted commercial lifecycle | **94/94 pass** (commercial, documents, agreements, invoices, signing, policy, facility lead, payment webhook, recurring, dispatch) |
| Targeted browser | **11/11 pass** (`admin-commercial`, `estimate-engines`) |
| `astro check` | 0 errors, 0 warnings, 11 pre-existing hints |
| Production build | 45 pages |
| `npm run validate` | 2,717 links, SEO, marketing registry, QR, GTM, checklist leak checks passed |
| Production D1 | 76 migrations, 139 tables at final verification (including Cloudflare internal metadata), 0 foreign-key violations |
| Live admin asset identity | `index.astro_astro_type_script_index_0_lang.hEWR6GyF.js` served |
| Live admin feature presence | `Sales packets and vendor documents`, `send_packet`, `preview_packet`, `Approve Net 15`, `send-checkout-link`, `legal_business_name`, `signer_name`, `payment_arrangement` |
| Live commercial form | authorized title, authorization acknowledgment, key-custody and billing-email fields present |
| Live facility checkout readiness | `facilityEnabled:false` (activation gate) |
| Unauthenticated packet APIs | `401` |
| Private asset upload | 14 PDFs uploaded to R2 and registered in D1 |
| External provider consumption | No Stripe charge, no customer email, no Resend packet send, no calendar write, no real signature, no production synthetic customer |

The production D1 export before migration is `backup-out/pre-commercial-2026-12-01.sql` (git-ignored). The migration was applied with a verified export, and `d1_migrations` records 76.

## 9. Remaining owner decisions and actions

1. Complete the Stripe test-mode acceptance. The exact blocker is the absence of a test-mode secret key in the local environment; no test-mode charge/refund was attempted.
2. After acceptance, set `COMMERCIAL_CHECKOUT_ACTIVATED=true` in Cloudflare and redeploy/confirm the verified build.
3. Upload the actual general liability and workers' compensation certificates to the private vendor library. The current PDFs say ?certificate available upon request? and do not invent certificate details.
4. Decide whether to obtain the $25,000 janitorial bond. Do not claim ?bonded? until an effective certificate exists.
5. Review and approve the proposed quality response targets and inspection frequency.
6. Confirm the commercial terms/fields for each proposal; the standard terms are pre-filled, but the owner must complete the transaction-specific identity, scope and billing fields.
7. Keep automatic recurring card charging inactive.
8. Do not claim attorney review of the legal templates.

## 10. Direct answers

1. **Which paperwork requires owner approval?** None of the nine corrected documents requires a new approval. They are already owner-approved `2026-11-23.customer-release.v1`. The packet activation is a configuration decision, not a document approval. Attorney review is not claimed.
2. **Which previously approved packets are activated?** `customer.commercial`, `customer.church` and `customer.property_management`.
3. **Has the empty legacy packet been safely resolved?** Yes ? `packet.commercial_client` is inactive; no history was deleted.
4. **Are standard commercial terms populated automatically?** Yes ? server default and editor pre-fill reference the approved library.
5. **Is signer title captured correctly?** Yes ? dedicated proposal fields, contact title and signing-request contact title; displayed in the facility schedule.
6. **Can the owner send the completed vendor packet from Admin?** Yes ? new Sales packets panel with preview, confirmation, attachments, delivery record and private-document approval.
7. **Can the owner send a personalized proposal?** Yes ? proposal editor, publish, preview and send-for-signature.
8. **Can the owner send a complete onboarding/signing packet?** Yes ? per-proposal bundle copies the active approved packet and adds the generated facility schedule, with conditional key custody and optional documents.
9. **Can eligible Tier A customers complete online checkout?** The functionality is implemented and tested, but **production is intentionally gated off** until Stripe test-mode acceptance and `COMMERCIAL_CHECKOUT_ACTIVATED=true`.
10. **Can Tier B/C and owner-acquired customers receive finalized checkout links?** Yes ? signed proposal, contract, first invoice and secure invoice payment link path; the owner can send the first invoice link from the contract row.
11. **Can customers Pay Now?** For owner-issued invoices, yes when Stripe/Resend are configured. For public Tier A, the code is ready but the production activation gate is closed.
12. **Can customers establish approved Net 15 invoice arrangements?** Yes ? proposal field, owner approval action and invoice guard. No automatic credit was granted.
13. **Can accepted commercial customers become active recurring accounts?** Yes ? contract, recurring schedule and manual crew assignment. Planning reservations remain distinguishable from real staffing.
14. **What remains unverified, disabled or blocked?** Public commercial checkout is gated off; Stripe test-mode acceptance is blocked by the missing test key; no live commercial transaction was performed; insurance certificates are not yet uploaded; the bond is not obtained; no attorney review; no dedicated inspection module; crew assignment is manual.
15. **What exact actions must the owner perform?** Complete the Stripe test-mode acceptance, set the activation flag, upload the actual certificates, decide on the bond, review the quality targets, and complete the first proposal?s transaction-specific fields.

## 11. Deployment note

The production deployment was performed with Wrangler because the release was not pushed to GitHub in this session. The deployment is live and the public site serves the new assets. If the owner prefers GitHub-controlled production history, the verified commit must be pushed to the production branch under separate explicit authorization; no push was performed here.
