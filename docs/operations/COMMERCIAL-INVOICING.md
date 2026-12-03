# Commercial invoicing — owner tool

A professional invoice for commercial customers, built from an editable JSON
source with verified business facts and explicit owner-completion fields.
The website never issues invoices; this is an owner tool
(`docs/operations/FINANCIAL-WORKFLOW.md`).

## Files

| File | Purpose |
| --- | --- |
| `assets/invoicing/commercial-invoice.example.json` | Editable source template (committed; contains no customer data) |
| `scripts/commercial-invoice.mjs` | Builds HTML + plain text + print/email-ready PDF |
| `src/lib/invoicing/invoice.ts` | Pure builder: totals, tax rules, escaping, placeholders |
| `invoice-out/` | Output (git-ignored — completed invoices contain customer data) |

## Usage

```
node scripts/commercial-invoice.mjs --data path/to/your-invoice.json
node scripts/commercial-invoice.mjs --sample      # previews the committed example
```

1. Copy `assets/invoicing/commercial-invoice.example.json` **outside the
   repository** (or to an untracked name) and fill it in.
2. Run the command above. Output:
   - `invoice-out/invoice-<number>.pdf` — print/email-ready (Letter, brand
     styling, background graphics);
   - `invoice-out/invoice-<number>.html` — the source rendering;
   - `invoice-out/invoice-<number>.txt` — plain-text version for the email body.
3. Complete every `[owner to complete]` field before sending. The tool prints a
   warning while any placeholder remains.
4. Attach the PDF; keep the file outside git.

## What the invoice contains

Invoice number · issue date · due date · billed-to company block · service
location · PO/reference · line items (description, quantity, unit price,
amount) · subtotal · total due · payment terms · payment methods ·
notes/scope · company contact block.

## Rules the tool enforces

- **Verified contact only.** The name, phone, email and website are checked
  against `src/config/business.ts`; a drifted value stops the build.
- **No invented financial details.** Bank details, tax IDs, registration
  numbers and late-fee/interest terms are never generated.
- **Tax only when supplied.** A tax row appears only when the owner provides
  both a label and a rate; otherwise it is omitted (never guessed).
- **Explicit owner-completion placeholders.** Unset due date, payment terms and
  legal entity render as `[Due date — owner to complete]`, etc., so an
  incomplete invoice cannot be sent by accident.
- **Arithmetic is deterministic.** Line amounts, subtotal, tax and total are
  computed to the cent from the supplied numbers.
- **Escaped values.** Customer-supplied text is HTML-escaped in the document.

## Owner decisions still required

- **Due date and payment terms** — the approved commercial policy is first
  invoice due immediately and subsequent invoices Net 15 only after written
  owner approval. Net 30 is not approved. The standalone manual tool still
  leaves the terms blank rather than inventing them.
- **Legal entity name** — `business.legalName` remains PENDING; complete the
  placeholder or leave it out knowingly.
- **Tax treatment** — in the application, commercial tax is determined from
  the confirmed service address and per-line taxability. The standalone manual
  invoice tool still requires an explicit label and rate; it never guesses.
- **Payment instructions** — the verified methods list (cards, Apple Pay,
  Google Pay, ACH) is included; any account/wire details must be added by the
  owner, never by the template.

## Testing

`tests/invoice.test.ts` covers the arithmetic, tax rules, placeholders,
escaping, the no-invented-details rule and the plain-text version.

## Commercial contract billing in the application

`src/lib/commercial/service.ts` generates contract invoices from the accepted
proposal and contract snapshot. The owner-approved savings policy is enforced in
`src/lib/commercial/pricing.ts`:

- first commercial cleaning 10% on the first eligible cleaning occurrence;
- six-month agreement 5% on eligible routine recurring charges within the term;
- annual agreement 7.5% on eligible routine recurring charges within the term;
- church cleaning 10% on eligible church charges;
- owner-approved competitive price matching.

One discount applies per eligible service charge; the largest eligible rate
controls. Taxes, travel, unrelated fees and non-service charges are excluded.
Each applied discount is recorded in `commercial_discount_applications` with its
base, rate, amount, scope, service period and rule version. The first-cleaning
redemption is limited to once per customer, with documented owner exceptions.

### Commercial sales tax

`src/lib/commercial/tax.ts` classifies each service line and resolves the
service-location jurisdiction from the verified property county first, with an
unambiguous ZIP only as a fallback. Escambia County is 7.5% and Santa Rosa
County is 7.0% under the effective-dated table; rates outside the verified
period fail closed to review. Conflicting or ambiguous addresses, unresolved
lines and Alabama commercial service are reviewed rather than assumed.

Nonresidential interior cleaning and exterior window cleaning are taxable.
Residential cleaning and residential common areas, exterior pressure washing of
a building, parking lot or parking structure, documented exempt sales and other
non-taxable lines are excluded. Mixed facilities are split into taxable and
non-taxable bases. Discounts are allocated before tax.

The 10% church discount is not a sales-tax exemption. A current Florida
Consumer’s Certificate of Exemption (Form DR-14), in force for the sale date,
with direct payment by the exempt organisation, is required for exemption and
stored privately in `commercial_tax_exemptions`. A zero-tax override requires an
owner reason and supporting evidence; an unresolved classification can be saved
as a draft but cannot be published, sent or contracted without that override.

Proposals, contracts and invoices store the jurisdiction, rate, taxable base,
non-taxable base, exemption basis, override evidence and tax amount in their
snapshots. Historical signed agreements and invoice amounts are not rewritten
when a later rate changes. Sales tax is a collected liability, not company
revenue or operating profit. Florida registration/remittance is surfaced as
`owner_verification_required` until the owner supplies evidence.

The owner-facing workflow remains: accepted proposal -> owner activates contract
-> generate first or next invoice -> review -> send secure payment link. No
public commercial checkout or automatic contract activation exists.
