> **Owner approvals (2026-11-22):** all 27 active corrected candidates were
> approved as exact versions in the Legal Registry. See
> `00 START HERE\LEGAL-REVIEW\APPROVED\APPROVED-VERSION-MANIFEST-2026-11-22.json`.
> The statements below describing no approvals are historical.

# Legal Document Register

> **Current corrected masters:** `docs/legal/templates-v3/` and
> `docs/legal/employee-v3/`. The final owner-review package and approval queue
> are in the Master Folder at `FINAL-APPROVAL-PACKAGE-2026-11-22\`. This
> 2026-11-19 register remains as historical documentation; where it conflicts
> with the corrected package, the corrected package and its version/hash
> manifest control.
>
> **Commercial Savings and tax drafts (2026-12-02/03):** versioned revisions of
> the Core Cleaning Service Terms, Commercial Cleaning Service Agreement and
> Church and Facility Cleaning Agreement reflecting the approved Commercial
> Savings policy, first-invoice timing, subsequent Net 15 on approval and
> commercial sales-tax handling are in `docs/legal/templates-v3.1/`. They are
> drafts only, are not imported into the production document library, and require
> owner and qualified Florida counsel approval before activation. The owner
> review collection, redlines and revision register are generated into the V3.1
> commercial packet at `06_LEGAL_DOCUMENTS_FOR_OWNER_REVIEW/`.

**Register version:** 2026-11-19.v1  
**Owner approval:** None recorded for the documents below  
**Attorney approval:** None recorded  
**Operational status:** All new templates are drafts. None may be sent or signed.

**Editable sources:** `docs/legal/templates/` and `docs/legal/employee/`  
**Rendered copies:** `legal-out/` (git-ignored; run `npm run legal:render`)  
**Admin workflow:** `/admin/` -> Documents & Agreements

## 1. Brand and identity used by every document

- Public name: **Sparkling Standard Cleaning Co.**
- Legal entity: **Sparkling Standard LLC**
- Slogan: **Standards That Sparkle.**
- Phone: **(850) 426-8479**
- Email: **admin@sparkling-standard.com**
- Website: **https://sparkling-standard.com**
- Logo: approved circular mark, `public/brand/sparkling-standard-circular-logo-1024.png`
  (see `docs/brand/LOGO-AUTHORITY.md`)

## 2. Customer documents

| ID | Document | Version | Source | Status | Legal review | Effective | Applies to |
| --- | --- | --- | --- | --- | --- | --- | --- |
| SS-CORE-2026-11 | Core Cleaning Service Terms | 2026-11-19.v1 | `templates/00-CORE-SERVICE-TERMS.md` | Draft - owner review required | Florida counsel required | Not effective | All services |
| SS-CUST-RES-ONE | Residential One-Time Cleaning Agreement | 2026-11-19.v1 | `templates/01-RESIDENTIAL-ONE-TIME-CLEANING-AGREEMENT.md` | Draft | Florida counsel required | Not effective | Residential one-time |
| SS-CUST-RES-REC | Residential Recurring Cleaning Agreement | 2026-11-19.v1 | `templates/02-RECURRING-RESIDENTIAL-CLEANING-AGREEMENT.md` | Draft | Florida counsel required | Not effective | Weekly / biweekly / monthly |
| SS-CUST-DEEP | Deep Cleaning Scope and Terms | 2026-11-19.v1 | `templates/03-DEEP-CLEANING-SCOPE-AND-TERMS.md` | Draft | Florida counsel required | Not effective | Deep and required first visit |
| SS-CUST-MOVE | Move-In / Move-Out Service Agreement | 2026-11-19.v1 | `templates/04-MOVE-IN-MOVE-OUT-SERVICE-AGREEMENT.md` | Draft | Florida counsel required | Not effective | Move-in / move-out |
| SS-CUST-STR | Vacation Rental / STR Service Agreement | 2026-11-19.v1 | `templates/05-VACATION-RENTAL-STR-SERVICE-AGREEMENT.md` | Draft | Florida counsel required | Not effective | STR turnover |
| SS-CUST-COM | Commercial Cleaning Service Agreement | 2026-11-19.v1 | `templates/06-COMMERCIAL-CLEANING-SERVICE-AGREEMENT.md` | Draft | Florida counsel required | Not effective | Commercial |
| SS-CUST-CHURCH | Church and Facility Cleaning Agreement | 2026-11-19.v1 | `templates/07-CHURCH-FACILITY-CLEANING-AGREEMENT.md` | Draft | Florida counsel required | Not effective | Church / facility |
| SS-CUST-ACCESS | Customer Service Access Authorization | 2026-11-19.v1 | `templates/08-CUSTOMER-SERVICE-ACCESS-AUTHORIZATION.md` | Draft | Florida counsel required | Not effective | Any unattended access |
| SS-CUST-CANCEL | Cancellation and Rescheduling Terms | 2026-11-19.v1 | `templates/09-CANCELLATION-AND-RESCHEDULING-TERMS.md` | Draft | Florida counsel required | Not effective | All services |
| SS-CUST-ADDON | Additional Service and Add-On Authorization | 2026-11-19.v1 | `templates/10-ADDITIONAL-SERVICE-ADD-ON-AUTHORIZATION.md` | Draft | Florida counsel required | Not effective | Added work |
| SS-CUST-PHOTO | Customer Photo and Marketing Consent | 2026-11-19.v1 | `templates/11-CUSTOMER-PHOTO-AND-MARKETING-CONSENT.md` | Draft | Florida counsel required | Not effective | Optional marketing |
| SS-CUST-AUTOPAY | Recurring Payment Authorization | 2026-11-19.v1 | `templates/12-RECURRING-PAYMENT-AUTHORIZATION.md` | Draft - feature NOT ACTIVE | Florida counsel required | Not effective | Only if owner activates autopay |

## 3. Employee documents

| ID | Document | Version | Source | Status | Legal review |
| --- | --- | --- | --- | --- | --- |
| SS-EMP-REGISTER | Employee Document Register | 2026-11-19.v1 | `employee/EMPLOYEE-DOCUMENT-REGISTER.md` | Draft | Employment counsel required |
| SS-EMP-HANDBOOK | Employee Handbook Acknowledgment | 2026-11-19.v1 | `employee/EMP-ONBOARD-HANDBOOK-ACKNOWLEDGMENT.md` | Draft | Employment counsel required |
| SS-EMP-PRIVACY | Confidentiality and Client Privacy Acknowledgment | 2026-11-19.v1 | `employee/EMP-ONBOARD-CONFIDENTIALITY-PRIVACY.md` | Draft | Employment counsel required |
| SS-EMP-TIME | Timekeeping and Location Acknowledgment | 2026-11-19.v1 | `employee/EMP-ONBOARD-TIMEKEEPING-GPS.md` | Draft | Employment counsel required |

Mandatory government forms (current Form I-9, Form W-4 and Florida new hire
reporting) are not replaced by these drafts.

## 4. Entity records

| ID | Document | Status | Location |
| --- | --- | --- | --- |
| SS-LLC-REVIEW | Entity Records and Operating Agreement Review | Owner review required | `docs/legal/ENTITY-RECORDS-AND-OPERATING-AGREEMENT.md` |
| - | Florida Articles of Organization | Located - preserve unchanged | Owner master workspace |
| - | EIN confirmation | Located - sensitive | Owner master workspace |
| - | Commercial insurance policy | Located - owner verify | Owner master workspace |
| - | Operating Agreement | Template only - not executed | Owner master workspace |
| - | Registered agent record | Not located | Owner action required |

## 5. Approval workflow

A document may become usable only after all of the following are recorded:

1. Owner completes the factual blanks and any owner decisions.
2. Qualified counsel reviews the final wording and records the review.
3. Owner approves the exact version in the admin Documents & Agreements section.
4. The document is uploaded or pasted as a new template and marked approved.
5. The applicable packet is updated and the enforcement stage is chosen.
6. A controlled signing test is completed with synthetic records.
7. The register below records the approval and effective date.

Until then the document stays a draft. A draft never creates a signing
requirement, and the owner must never tell a customer that a document is
attorney-approved without an actual attorney review.

## 6. Approval record

| Document ID | Version | Owner approved on | Attorney reviewed on | Effective date | Approved in admin by |
| --- | --- | --- | --- | --- | --- |
| SS-CORE-2026-11 | 2026-11-19.v1 | Not approved | Not reviewed | Not effective | - |
| SS-CUST-RES-ONE | 2026-11-19.v1 | Not approved | Not reviewed | Not effective | - |
| SS-CUST-RES-REC | 2026-11-19.v1 | Not approved | Not reviewed | Not effective | - |
| SS-CUST-DEEP | 2026-11-19.v1 | Not approved | Not reviewed | Not effective | - |
| SS-CUST-MOVE | 2026-11-19.v1 | Not approved | Not reviewed | Not effective | - |
| SS-CUST-STR | 2026-11-19.v1 | Not approved | Not reviewed | Not effective | - |
| SS-CUST-COM | 2026-11-19.v1 | Not approved | Not reviewed | Not effective | - |
| SS-CUST-CHURCH | 2026-11-19.v1 | Not approved | Not reviewed | Not effective | - |
| SS-CUST-ACCESS | 2026-11-19.v1 | Not approved | Not reviewed | Not effective | - |
| SS-CUST-CANCEL | 2026-11-19.v1 | Not approved | Not reviewed | Not effective | - |
| SS-CUST-ADDON | 2026-11-19.v1 | Not approved | Not reviewed | Not effective | - |
| SS-CUST-PHOTO | 2026-11-19.v1 | Not approved | Not reviewed | Not effective | - |
| SS-CUST-AUTOPAY | 2026-11-19.v1 | Not approved | Not reviewed | Not effective | - |
| SS-EMP-HANDBOOK | 2026-11-19.v1 | Not approved | Not reviewed | Not effective | - |
| SS-EMP-PRIVACY | 2026-11-19.v1 | Not approved | Not reviewed | Not effective | - |
| SS-EMP-TIME | 2026-11-19.v1 | Not approved | Not reviewed | Not effective | - |

## 7. Flags for counsel

Counsel should specifically review:

- the Florida three-business-day cancellation language and its interaction with
  the recurring-service structure;
- whether any limitation of liability is enforceable and how it should read;
- the commercial Net 15 terms and any late-charge policy;
- the church 10% discount wording and tax-exemption handling;
- the e-signature consent, evidence package and paper-copy procedure;
- the employee acknowledgments and at-will language;
- the operating agreement and member/ownership facts;
- any insurance, bonding or licensing statement before it is published; and
- whether Alabama service needs separate venue/consumer disclosures.
