# Commercial tax, editable Word masters and legal review closeout — 2026-12-03

**Status:** implemented and verified in the development repository. **Not deployed to production. No production migration was applied. No legal document was activated. No V3.1 collateral was published.**

## Start state

- Branch `main`
- HEAD `243997721d07ea166ac4e71fc82d6d3bc09687e6`
- Uncommitted commercial finalization work from the previous session was preserved and extended.
- Existing approved residential, marketing and estimator behaviour was not changed.

## Commercial sales tax

- Effective-dated Florida rates:
  - Escambia County 7.5% (6.0% state + 1.5% county), verified through 2038-12-31 using FDOR TIP 26A01-16.
  - Santa Rosa County 7.0% (6.0% state + 1.0% county), verified through 2031-12-31 using FDOR TIP 26A01-25.
  - Rates outside the verified period fail closed to review.
- Jurisdiction is resolved from the confirmed service address, using the verified property county first and an unambiguous ZIP only as a fallback. Conflicting county/ZIP, ambiguous ZIP (for example 32561), missing state and Alabama commercial service fail closed to review.
- Taxability is classified per service line:
  - nonresidential interior cleaning — taxable;
  - residential cleaning and residential common areas — not taxable;
  - exterior pressure washing of a building, parking lot or parking structure — not taxable;
  - exterior window cleaning — taxable (Rule 12A-1.0091);
  - unresolved line — review required;
  - documented exemption — exempt.
- Mixed facilities are split into taxable and non-taxable bases. Discounts are allocated across those bases before tax.
- The 10% church discount remains a price discount, not a tax exemption. A current Florida Consumer's Certificate of Exemption (Form DR-14), verified in force for the sale date and paid directly by the exempt organisation, is required for exemption.
- Private `commercial_tax_exemptions` register added with certificate number, status, effective/expiration dates, document reference, verification and audit.
- Proposal/contract tax snapshots store jurisdiction, rate, taxable base, non-taxable base, exemption basis, override reason/evidence, first and ongoing invoice tax amounts. Invoice `tax_snapshot_json` is populated.
- A zero-tax override requires an owner actor, a reason of at least 10 characters and supporting evidence. An unresolved classification can be saved as a draft but cannot be published, sent or contracted without a documented override.
- Florida registration/remittance is explicitly surfaced as `owner_verification_required`; the application does not claim registration.
- Finance reporting now separates sales tax collected (a liability) from service revenue. Monthly collected cash is labelled as including sales tax.
- First invoice is due immediately. Net 15 applies only to subsequent invoices after written owner approval. Net 30 remains unapproved.

## Pricing acceptance

The approved illustrative case (four routine cleanings at $200 before discounts, Escambia 7.5%, no unrelated fees, qualifying new customer):

| Agreement | First invoice | Subsequent invoice |
| --- | ---: | ---: |
| Month-to-month | $838.50 | $860.00 |
| Six-month | $806.25 | $817.00 |
| Annual | $790.13 | $795.50 |
| Eligible taxable church | $774.00 | $774.00 |

Santa Rosa scenarios were also verified at 7.0%: $834.60/$856.00, $802.50/$813.20, $786.45/$791.80 and $770.40/$770.40. Mixed taxable/non-taxable, exterior pressure washing, exterior window cleaning, exemption, expired certificate, unresolved ZIP, unresolved line, owner override, rounding and effective-date changes are covered by `tests/commercial-tax.test.ts` and `tests/commercial.test.ts`.

## Editable Microsoft Word masters

Nine genuine OOXML `.docx` masters were generated from the approved Version 3.1 content and verified in Microsoft Word 16 (not a compatible substitute):

| Document | Pages in Word | Form fields |
| --- | ---: | ---: |
| Commercial Leave-Behind | 1 | 0 (page fields only) |
| Commercial Capability Statement | 2 | 0 (page fields only) |
| Commercial Vendor Qualification Package | 10 | 0 (page fields only) |
| Commercial Cleaning Scope of Work | 2 | 0 |
| Quality Assurance and Inspection Program | 4 | 0 |
| Safety, Security and Personnel Standards | 2 | 0 |
| Commercial Onboarding Overview | 1 | 0 |
| Insurance and Vendor Qualifications | 1 | 0 |
| Commercial Walkthrough Form | 3 | 79 legacy Word form fields |

- Editable paragraphs, headings, tables, photographs, QR image, hyperlinks, header/footer, page numbering and the cream/rose/champagne/charcoal palette are present.
- The owner-approved fonts Great Vibes, Fraunces and Nunito Sans were installed for Word rendering.
- The walkthrough remains practical for printing and editing; the separate interactive fillable PDF is preserved unchanged.
- Each DOCX was opened and exported to PDF by Microsoft Word. The generated PDF proofs are in `07_TECHNICAL_RELEASE_VERIFICATION/WORD_PDF_PROOFS/`.
- The generator does not overwrite existing owner-edited Word masters unless `--force` is explicitly supplied. Word edits do not automatically synchronise back to HTML.

## Workspace and legal review

- `START-HERE.docx` and `START-HERE.md` explain where the print PDFs, Word masters, legal review and technical evidence live, and how to edit and republish.
- `06_LEGAL_DOCUMENTS_FOR_OWNER_REVIEW/` contains current approved references, proposed Version 3.1 drafts, editable Word copies, clean PDFs, redline comparisons and the legal revision register.
- Three agreements require amendment: Core Cleaning Service Terms, Commercial Cleaning Service Agreement and Church and Facility Cleaning Agreement. Unaffected residential, cancellation and access/photo/autopay documents retain their current approved versions.
- The revised drafts incorporate first-invoice timing, subsequent Net 15, four savings offers, non-combination, tax jurisdiction/taxability, DR-14 handling, historical snapshots and the owner override rule.
- Nothing in the legal review folder is approved, active or legally verified.

## Approved residential quarter sheet

The owner-approved final residential quarter-sheet assets were copied byte-for-byte from Downloads into:

- `C:\Users\thoma\Documents\Sparkling-Standard-Master\04-Marketing-and-Social\Residential-Quarter-Sheet-Approved-2026-12-02\`
- `C:\Users\thoma\Documents\Sparkling-Standard-Master\01-Website-Repository\assets\field-acquisition\approved-residential-quarter-sheet\`

SHA-256:

- `Sparkling_Residential_Final_600dpi.png` — `fb9a2f9c56c436bf290643dce1b13543011ec7b6527bb8f2a5b041b83a7e00cb`
- `Sparkling_Residential_Final_Quarter_Sheet.pdf` — `7759f0beed97005572399e85f75b03a346a1ca72f8a08ab47785ddd71d27bbd7`
- `Sparkling_Residential_Final_4up.pdf` — `2d59d1fe8870a659049e8d9476af5aa2a0352fe7859e3bb75824212ea21d8051`

The approved design includes the original bottom promotional ribbon. The ribbon-free alternative was not searched for, recovered, recreated or archived.

## Verification performed

| Check | Actual result |
| --- | --- |
| `npm run check` | 0 errors |
| `npm test` | 1,325 tests; 1,324 pass; 1 pre-existing skip; 0 fail |
| `npm run build` | 45 pages built |
| `npm run validate` | 2,717 internal links; SEO, marketing registry, QR and checklist checks passed |
| `node --test tests/commercial-pricing.test.ts tests/commercial.test.ts tests/commercial-assets.test.ts` | pass |
| `node --test tests/commercial-tax.test.ts` | 8/8 pass |
| Full browser suite | **302/302 pass**, 0 fail, 0 skipped. A fixed admin fixture date that had become past-dated was corrected before the final run. |
| Microsoft Word open/export | all 9 DOCX opened; PDF proofs generated; walkthrough reported 79 fields |
| Admin screenshots | 10 populated synthetic screenshots captured in `07_TECHNICAL_RELEASE_VERIFICATION/ADMIN_SCREENSHOTS/` |

No live charge, customer email, signature request, booking or historical invoice was created or modified by this verification.

## Remote CI and staging

- Development branch: `release/2026-12-03-commercial-tax-word-legal`
- Source commit: `eac87f074122403de4c377417aae7bdc0452578d`
- Pull request: https://github.com/Sparkling-Standard-Cleaning-Co/Sparkling-Standard-Cleaning/pull/7 (draft; not merged)
- Remote CI: GitHub Actions `validate` workflow run **47219595490** — record the final result from the PR check before release.
- Cloudflare Pages created a branch preview record: deployment **ca12f08d-8482-4baf-94bb-7fe2e6b1cd92**, branch `release/2026-12-03-commercial-tax-word-legal`, source `eac87f0`, URL `https://ca12f08d.sparkling-standard-cleaning.pages.dev`.
- **Staging blocker:** that preview record was Idle and returned HTTP 404 on 2026-12-03. No isolated staging D1 database, preview bindings or preview secrets exist in this repository. A local `wrangler pages deploy dist` would omit the Pages Functions, and a preview using production bindings could touch production data. No remote staging verification is therefore claimed. Local unit, browser, build and validation results are local verification, not remote staging.

## Safe release procedure (owner approval required)

1. Export and verify production D1 and R2 commercial assets.
2. Review migration `0078_commercial_pricing_assets_v31.sql` and `0079_commercial_tax_jurisdiction.sql`.
3. Apply migrations to production D1 before deploying application code.
4. Deploy the verified build through the normal Cloudflare Pages pipeline.
5. Verify the owner-only commercial workspace with synthetic records.
6. Do not publish V3.1 assets or activate legal drafts without explicit owner approval.
7. Confirm Florida sales-tax registration and DR-15 filing access before collecting live sales tax.

## Rollback

- Application rollback: redeploy the previous known-good Cloudflare Pages deployment.
- Migrations 0078 and 0079 are additive. Leave the added columns/tables in place to preserve records created during the release window.
- Do not delete historical invoices, signed agreements, discount applications, tax exemptions or R2 objects.
- Restore from a verified D1 export only under the documented owner-controlled process.

## Outstanding owner actions

- Approve production migration and deployment.
- Approve V3.1 external use and physical print proofing.
- Obtain qualified Florida counsel and tax-professional review of the three revised legal drafts.
- Confirm Florida sales-tax registration/remittance status.
- Verify the active janitorial bond, general liability and workers compensation documents before vendor delivery.
- Verify Alabama registration, insurance territory and local requirements before Alabama commercial marketing.
