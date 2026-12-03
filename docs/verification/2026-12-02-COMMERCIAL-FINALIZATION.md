# Commercial operations finalization — implementation verification (2026-12-02)

**Status:** implemented and verified in the development repository. **Not deployed to production. No production migration was applied. V3.1 assets were not published.**

## Start state

- Branch `main`
- HEAD `243997721d07ea166ac4e71fc82d6d3bc09687e6`
- Application baseline `a6a8974`
- Working tree clean before implementation
- Version 3 collateral preserved at `Commercial_Sales_Packet_2026-12-02_V3`

## Implemented

### Structured commercial savings

- Owner policy implemented in `src/lib/commercial/pricing.ts`:
  - 10% first eligible commercial cleaning occurrence
  - 5% six-month routine recurring charges within the term
  - 7.5% annual routine recurring charges within the twelve-month term
  - 10% eligible church cleaning
  - discretionary owner-approved competitive price matching
  - one discount per eligible service charge; largest eligible rate controls
  - taxes, travel, unrelated fees, gifts and non-service charges excluded
  - term-expiry and renewal behavior
  - integer-cent calculations and tax on discounted amounts
- Proposals store the agreement term, eligibility rules, price-match reference, calculation summary, owner-only cost inputs and margin review.
- Contracts copy the accepted rules and term. Invoices record each applied discount with offer, rate, base, amount, scope, pool, service period, eligibility and rule version.
- First-cleaning redemption is limited to once per customer. Documented owner exceptions are recorded. A partial unique index blocks concurrent duplicate redemption. Invoice creation, contract linkage and discount records commit in one batch where D1 supports it.
- Historical manual dollar discounts and historical invoices remain compatible. Historical tax and pricing snapshots are not rewritten.

### Asset library

- One active version per logical family, enforced by a partial unique index.
- Family/version metadata, replacement linkage, archive reason and restore history.
- Atomic replacement order: archive prior active, insert new active in one transaction/batch; rollback removes the new R2 object and keeps the prior active version.
- Concurrent replacement cannot leave two active versions.
- Owner-authenticated full-size inline preview with private/no-store headers.
- Packet delivery records store an immutable asset snapshot and SHA-256.
- Authorized vendor credential delivery is a separate owner-only path with recipient, purpose and delivery history. Private vendor documents are excluded from general marketing packet selectors.
- Asset-family dry-run report: `npm run commercial:asset-families -- <export.sqlite-or-json>`.

### Admin

- Agreement term, start/end dates, four savings checkboxes, price-match review, owner-only cost/margin review.
- Task visits-per-month so the first-cleaning discount applies to the first occurrence, not the whole first invoice.
- One-time charge category so cleaning services are distinguished from add-ons, fees and travel.
- Versioned asset library with preview, download, replace, archive, restore and packet selection.
- Vendor credential delivery panel.

### Collateral

Version 3.1 is built at `Commercial_Sales_Packet_2026-12-02_V3.1` with the authorized corrections and all four Commercial Savings offers. Version 3 is preserved unchanged.

### Legal drafts

Versioned commercial and church draft revisions are in `docs/legal/templates-v3.1/`. They are not active, not imported into the production library and require owner and Florida counsel approval.

## Verification performed

| Check | Result |
| --- | --- |
| `npm run check` | 0 errors |
| `npm test` | 1,314 tests; 1,313 pass; 1 pre-existing skip; 0 fail |
| Targeted commercial pricing | 12/12 pass |
| Targeted commercial integration | 21/21 pass |
| Targeted asset lifecycle | 8/8 pass |
| `npm run build` | 45 pages built |
| `npm run validate` | 2,717 internal links, SEO, marketing registry, QR and checklist checks passed |
| `node --test tests/browser/admin-commercial.test.mjs` | passed; payload includes agreement term, savings rule and visits-per-month |
| Full browser suite | 302/302 pass |
| V3.1 collateral build | 9 PDFs, 24 pages, 95 walkthrough fields, QR/links/page-size/fill checks passed |
| Layout audit | no overflow, clipping or out-of-sheet elements |

No live customer email, charge, refund, booking, signature or production record was created or changed by verification.

## Safe release procedure (requires owner approval)

1. Export and verify the production D1 database and R2 commercial asset inventory.
2. Run `npm run commercial:asset-families -- <export>` and review any family with multiple active documents. The migration is conservative and will not merge ambiguous groups.
3. Apply migration `0078_commercial_pricing_assets_v31.sql` to production D1 before deploying application code.
4. Deploy the verified build through the normal Cloudflare Pages pipeline.
5. Verify the owner-only commercial workspace: proposal editor, savings calculation, asset families, preview and vendor delivery.
6. Verify a synthetic commercial proposal and first/ongoing invoice in a non-customer test record. Do not send customer email or create a live charge.
7. Publish V3.1 assets only after explicit owner approval.

## Rollback

- Application rollback: redeploy the previous known-good commit and Cloudflare Pages deployment.
- Migration `0078` is additive. Rolling back the application does not require dropping the new columns or tables; leave them in place to preserve any records created during the release window.
- If a release-created record must be reverted, do it through the documented owner-controlled process after a verified D1 export. Do not delete historical invoices, signed agreements, discount applications or R2 objects.
- No historical R2 object is overwritten by replacement, archive or restore.

## Outstanding owner approvals

- Approve V3.1 for external use and physical print proofing.
- Approve production migration and deployment.
- Approve the revised commercial/church legal drafts before activation.
- Obtain the actual active janitorial bond certificate and verify general liability/workers compensation documents before vendor delivery.
- Verify Alabama registration, insurance territory and local requirements before Alabama marketing.
