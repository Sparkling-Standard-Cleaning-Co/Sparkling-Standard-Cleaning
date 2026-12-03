# Migration and existing-data compatibility report — 0078

**Migration:** `0078_commercial_pricing_assets_v31.sql`  
**Status:** applied to the development/test in-memory database only. **Not applied to production.**

## Compatibility summary

| Area | Effect on existing data |
| --- | --- |
| `commercial_proposals` | New columns have defaults. Existing proposals remain `month_to_month` with no structured rules and continue using the historical manual `discount_cents` path. |
| `commercial_contracts` | New columns have defaults. Existing contracts keep their existing totals, dates and snapshot. No historical invoice is recalculated or rewritten. |
| `commercial_sales_assets` | Family/version/confidentiality columns are backfilled conservatively. R2 keys, bytes, checksums and filenames are untouched. |
| `commercial_packet_deliveries` | New snapshot columns default to empty. Existing delivery records are not modified. |
| New tables | Discount applications, price matches and vendor document deliveries are empty until used. |
| Indexes | New partial unique indexes apply only to new active asset families and ordinary first-cleaning redemptions. Historical rows are not deleted. |

## Asset-family backfill

1. A kind with exactly one active document receives the stable family key equal to its kind.
2. Every remaining document receives `kind-<last 8 characters of id>` so no historical row collides.
3. Version labels default to `Version 1`; confidentiality is derived from kind/visibility.
4. The partial unique index is `(kind, family_key) WHERE status = 'active' AND family_key <> ''`.

The backfill does not merge separate documents. Run the dry-run report against a production export before applying:

```powershell
npm run commercial:asset-families -- <d1-export.sqlite-or-json>
```

The report lists every asset and flags any kind with multiple active documents. Those groups should be reviewed before any manual family-key assignment. After review, the owner can map an archived historical document to its stable family from Admin -> Commercial Accounts -> Commercial asset library -> Map to family / set version.

## Historical discount compatibility

- Existing proposals with `discount_rules_json = '[]'` use the original whole-proposal manual discount on the first invoice only.
- Existing contracts with the same empty rules continue to bill recurring invoices without the manual first-invoice discount, matching the prior behavior.
- New structured rules are opt-in through the owner workflow. No existing proposal or contract is silently converted.
- Historical tax and pricing snapshots are preserved. The new pricing engine does not rewrite stored totals.

## Rollback

The migration is additive. Application rollback does not require dropping the added columns or tables, and doing so would risk data loss if any release-window records exist. Leave the schema in place and redeploy the prior application build. Restore from a verified D1 export only if a release-created record must be reverted under owner control.

## Production preflight

1. Export and verify production D1.
2. Run the asset-family dry-run report.
3. Confirm R2 commercial assets are backed up.
4. Apply migration `0078` before deploying application code.
5. Verify existing proposals and contracts still render and bill correctly.
6. Verify a synthetic structured proposal and invoice.
7. Publish V3.1 assets only after explicit owner approval.
