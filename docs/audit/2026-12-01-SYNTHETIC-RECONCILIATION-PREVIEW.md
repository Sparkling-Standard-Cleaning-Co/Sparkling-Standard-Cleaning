# Synthetic record and primary-contact reconciliation preview - 2026-12-01

**Status: owner-approved exact classification applied 2026-12-01.** The lead and booking request listed below were marked test and the pending request was closed without notification. No executed document, payment, customer or other record was deleted or rewritten. The preview remains as evidence of the pre-change state.

## Confirmed synthetic owner-test identity

Customer `cust_6c0e9760-561a-44c5-8ae3-bebb55c2853f` is the archived `Your Name Here` website
test record. Its relationships at review time:

| Record type | Count / identifiers | Classification |
| --- | --- | --- |
| Customer | `cust_6c0e9760-561a-44c5-8ae3-bebb55c2853f`, archived | Confirmed synthetic |
| Properties | `prop_1b5866ad-a289-428d-a917-222ea8c39e2d`, `prop_f35349ae-0f06-485c-bb20-b286dee9ab0a`, `prop_941a65f4-c166-4d4b-aa42-4df9578ab953` | Confirmed synthetic |
| Leads | 7 leads; 6 already `is_test=1`; `lead_27eb2797-8afc-4a98-8110-db5b5493bebc` is still `is_test=0` | Confirmed synthetic; one classification gap |
| Booking requests | 7; 6 declined; `BR-2026-12-04__de75b69a-f988-4d30-9729-9b417edf5bfe` is pending and `is_test=0` | Confirmed synthetic; one classification gap |
| Checkout sessions | 0 matching the test quote references | None found |
| Signing packets | `signreq_43eac4e7-0835-4a2a-aefe-5f9cda11b43e`, `signreq_9168e333-8796-43a0-8195-f88a0d216319`, `signreq_e40ac8b7-9861-4a06-8b7e-e4baa32b3b40`; all signed/executed | Confirmed synthetic executed copies |
| Financial records | 0 payments/invoices linked to this customer | None found |

Recommended owner action:
1. Mark the remaining lead and pending booking request as test records.
2. Keep the customer archived; do not delete or merge.
3. Preserve the executed synthetic copies as historical test evidence; do not re-sign or rewrite.
4. Exclude the marked records from genuine operational metrics using the existing `is_test`
   classification. The pending request is not a real appointment and should not be confirmed.

## Multiple primary contacts

The following customer IDs currently have more than one primary contact of a kind. Contact values
are intentionally omitted from this preview; the admin customer file shows them to the owner.

| Customer ID | Kind | Contact IDs | Evidence | Recommendation |
| --- | --- | --- | --- | --- |
| `cust_1f11a2e8-c013-40e1-8f92-7450cf2e96b0` | email | `ct_aea955e4-4a33-4ffa-a168-434c92ac42cb`, `ct_d952536b-9fb1-4679-a728-e1a4c2420f41` | Owner/admin account; newer address appears malformed | Require owner selection; preserve both |
| `cust_1f11a2e8-c013-40e1-8f92-7450cf2e96b0` | phone | `ct_4390f41f-789c-481c-9c1b-31d58b6b019f`, `ct_3c5c1bcd-f6c2-44ff-a13c-915a862c801d`, `ct_cf4919c3-4568-4b43-8eed-dabd3a930992` | Mixed formatted/11-digit values; no reliable primary evidence | Require owner selection; preserve all |
| `cust_6c0e9760-561a-44c5-8ae3-bebb55c2853f` | email | `ct_990aeba0-0ad6-4480-bb98-aa2ec162436b`, `ct_91dcc813-fbac-4991-84e9-d7c79d7ab3b6` | Synthetic test record; newer transaction payload used `email.address@usa.com` | Keep synthetic; classify, do not merge |
| `cust_6c0e9760-561a-44c5-8ae3-bebb55c2853f` | phone | `ct_dd8ac242-ec05-49ce-8bd5-9d9ee51b2bb4`, `ct_2e70878d-699d-448f-981b-3936fb19edb5`, `ct_5947cacc-6a65-4fe9-a63c-2a35f030c770` | Synthetic test values; latest booking payload used `8507777777` | Keep synthetic; classify, do not merge |
| `cust_7f5a4841-506b-4c74-8781-83797c20b43c` | email | `ct_17c6e7eb-88f8-4338-aa23-b7a195534a5c`, `ct_53f98868-7497-44db-9adc-cd6da415e0a1` | Owner diagnostic address and owner address | Require owner selection; preserve both |

The new atomic claim mechanism prevents future primary-contact conflicts when a contact is written
again. Existing rows are not rewritten by this preview.

## Exposed signing session

Production has **0 active pending/partially-signed signing links**. The signing request visible in
the owner screenshot is signed and executed, and its token is no longer an active pending link.
No revocation was necessary. The signing page is a standalone no-analytics page; no signing token
was found in analytics configuration or application logs during this review.

## Proposed sequence

1. Owner reviews and approves the test classifications.
2. Mark the two unclassified synthetic records as test.
3. Owner selects primary contacts in the admin customer file; no automatic timestamp-only choice.
4. Preserve all executed documents and financial history.
5. Re-run aggregate reporting and confirm the synthetic records are excluded.
