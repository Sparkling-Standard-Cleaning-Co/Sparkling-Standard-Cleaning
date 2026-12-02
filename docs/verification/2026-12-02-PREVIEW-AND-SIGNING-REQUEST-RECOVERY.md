# Packet preview layout and signing-request recovery — 2026-12-02

## 1. Release identity

| Item | Value |
| --- | --- |
| Starting branch | `production-safe` |
| Starting HEAD | `85d7b80` |
| Application commit | `a6a8974` |
| Synchronized branches | `production-safe` and `main` at `a6a8974` |
| CI | `46958089150` (`production-safe`) and `46959661805` (`main`), both green with browser **302/302** |
| Production deployment | `44679489-d79c-4be4-a2b1-90ad6a99f549` (branch `main`, source `a6a8974`) |
| Live verification | 2026-12-02; served admin asset matches the verified build and the new preview controls are present |
| Scope | Targeted usability correction; no schema change |
| Database | No migration and no write performed during verification |

## 2. Packet preview root cause

The Preview button did open a dialog, but the shared `.admin-dialog` width rule appeared later in
`admin.css` than `.admin-dialog--packet-preview` and had equal specificity. The dialog therefore
stayed at the generic `34rem` confirmation width. The responsive workspace rules existed, but they
were operating inside a 544px shell; the document was compressed into an unreadable column.

The regression test had only checked that the dialog opened, not that its width, document width,
scrolling, zoom, navigation or mobile behaviour were usable.

## 3. Corrected review interface

The packet preview is now a dedicated document-review workspace:

- Desktop uses `min(95vw, 112rem)` × `min(94dvh, 72rem)`.
- The document occupies the remaining workspace beside a compact 21rem navigation column.
- Documents render at their branded width with their original proportions, no forced line breaks
  or horizontal overflow.
- The preview header and toolbar stay outside the scrolling document.
- A Full screen action expands the dialog; Close remains available.
- Zoom controls support 80%, 100%, 125% and 150%.
- Previous / Next and the numbered document list change the displayed agreement immediately.
- Download this document and Print / Save packet PDF are in the consistent toolbar.
- Print renders the complete packet; the on-screen viewer shows one document at a time.
- Historical signing snapshots download the exact issued text as an HTML file rather than the
  current template version.
- Mobile uses a full-viewport preview, a collapsible Documents selector, full-width document
  rendering and no horizontal overflow.

The navigation is a compact list showing document name, required/optional status, conditional
status and version. Download/print actions are not repeated in the list.

## 4. Signing request root cause

`GET /api/admin/documents?view=request` returns `{ request, signatures, subject, commercial,
ownerEmail }` with the request row at the top level. The admin client expected
`data.request.request`, so every valid detail response failed the shape check and produced the
generic “That signing request could not be loaded” message.

The browser regression had mocked the API with the nested shape, so it masked the production
defect.

## 5. Signing request recovery

- The client now accepts the actual top-level shape and remains compatible with older nested
  payloads.
- The detail endpoint enriches the request with the customer/employee subject, property address,
  and commercial proposal link.
- The detail view lists every included agreement from the immutable requirement snapshot,
  including unsigned, signed, awaiting-verification, void and completed states.
- Signed copies download individually; the executed copy remains available for completed requests.
- Preview included agreements opens the historical snapshot in the corrected document workspace.
- Status-appropriate actions are shown: Resend/Revoke only for pending or partially signed,
  countersign/verify only when required, executed copy only when executed.
- Open customer and Open proposal links are provided where applicable.
- Delivery/owner-email status, timestamps and signed price remain visible.
- The Signing Requests list defaults to all statuses so completed and void records remain
  accessible; the active filter is still available.
- Recent signing activity, customer-file agreement lists and booking agreement lists now open the
  corresponding signing request directly.

Error handling now distinguishes expired administrator session, insufficient permission, genuine
not-found, invalid identifier, temporary service/server failure and incomplete payload, with a
safe Try again / Close recovery path. No internal data is exposed in the message.

## 6. Verification

| Check | Result |
| --- | --- |
| Full unit suite | **1,289 tests: 1,288 pass, 0 fail, 1 pre-existing skip** |
| Full browser suite | **302/302 pass** (run with bounded concurrency for deterministic CI) |
| `astro check` | 0 errors, 0 warnings, 11 pre-existing hints |
| Production build | 45 pages |
| `npm run validate` | 2,717 links, SEO, marketing registry, QR, GTM and checklist checks passed |
| Packet preview browser regression | Desktop width/height, document share, zoom, next, print dispatch and mobile full-screen/collapsible selector pass |
| Signing detail browser regression | Real API shape, included agreements, historical preview, completed/void/employee actions and permission-error message pass |
| Production D1 read-only check | 14 signing requests (9 signed, 5 void), 93 signatures; every requirement snapshot is valid JSON with 8–11 documents |

Screenshots inspected at 1920×1080, 1366×768, 768×1024 and 390×844 for Church / Facility,
Commercial, Recurring Residential and Employee Onboarding packets, plus the mobile selector and a
real production signing-request detail/preview.

Screenshot evidence is retained in
[`2026-12-02-preview-layout/`](2026-12-02-preview-layout/).

## 7. Live deployment verification

- Cloudflare Pages deployment `44679489-d79c-4be4-a2b1-90ad6a99f549` is active on branch `main` at
  `https://sparkling-standard.com`.
- The live `/admin/` page serves
  `/_astro/index.astro_astro_type_script_index_0_lang.C8cO5WsN.js`, matching the verified local
  build.
- The live admin stylesheet contains the compound
  `.admin-dialog.admin-dialog--packet-preview` rule at `min(95vw,112rem)`, the mobile
  full-viewport rules and the collapsible Documents selector.
- The live page contains the packet-preview dialog markup and renders **All statuses** selected by
  default in the Signing Requests filter.

## 8. Remaining owner acceptance

- Open existing Signing Requests in production and confirm the historical packet preview and
  executed-copy download.
- Confirm the new default “All statuses” list matches the owner's preferred daily workflow.
- No live customer email, signature, charge or destructive database operation was performed.
