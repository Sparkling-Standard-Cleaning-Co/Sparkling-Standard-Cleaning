# Reporting Metric Dictionary

The Reports workspace (`Admin -> Reports`) and `GET /api/admin/reports` return the
same metric dictionary with every report so a figure can be explained
consistently. All amounts are USD cents stored as integers and displayed as
currency. Reports respect the actor's branch scope.

## Accounting stages

| Key | Label | Definition | Excludes / caveats |
| --- | --- | --- | --- |
| `financial.quotedCents` | Open quoted estimates | Total of estimates with status `quoted`, `preliminary` or `accepted`. | Draft, expired and void estimates. Quoted value is not revenue. |
| `financial.invoicedCents` | Invoiced (non-void) | Sum of invoice totals excluding void invoices. | Void invoices; unbilled work. |
| `financial.collectedCents` | Collected payments | Sum of succeeded payments in the `payments` ledger. | Pending, failed and refunded-only records are not collected cash. |
| `financial.outstandingCents` | Outstanding balances | Remaining balance on `open`, `partially_paid` and `overdue` invoices. | Paid, void and draft invoices. |
| `financial.discountCents` | Discounts on invoices | Discounts recorded on non-void invoices. | Promotional value not applied to an invoice. |
| `financial.refundedCents` | Refunded | Succeeded refunds in the `refunds` ledger. | Pending or failed refund attempts. |
| `financial.netCollectedCents` | Net collected | Collected payments minus succeeded refunds (floored at zero). | Processing fees are not recorded here. |
| `financial.recurringMonthlyCents` | Recurring monthly value | Active recurring plan price normalized monthly (weekly × 52/12, biweekly × 26/12). | Paused, cancelled and completed plans; tax; add-ons not in plan price. |

## Receivables aging

`aging` groups open invoice balances by days past due from the invoice due date:
current (not yet due), 1–30, 31–60, 61–90 and 90+ days. Void and paid invoices
are excluded. Clocks use calendar days in the business time zone.

## Retention, conversion and lead sources

- **Repeat-customer retention**: customers with at least two completed
  appointments divided by customers with at least one completed appointment.
  Cancelled, no-show and future appointments are excluded.
- **Active recurring customers**: distinct customers with an active recurring
  plan.
- **Closed win rate**: won inquiries divided by won plus lost inquiries.
- **Overall won**: won inquiries divided by all active-pipeline inquiries.
- **Estimate acceptance**: accepted estimates divided by decided estimates
  (`accepted` + `quoted` + `expired`).
- **Lead-source performance**: inquiry counts, open/won/lost counts and
  estimated value grouped by `leads.source`. Test, duplicate and archived
  inquiries are excluded. Estimated value prefers the stored estimate value,
  then the latest estimate total, then a payload price; it is not collected
  revenue.

## Labor, variance and utilization

- **Employee labor hours**: closed `work` intervals from `time_intervals`,
  grouped by team member. Open intervals and break/meal time are excluded.
  Timekeeping records job-related events only; no continuous location
  surveillance is used.
- **Duration variance**: recorded work minutes minus the appointment estimated
  duration for completed jobs that have closed work intervals.
- **Scheduling utilization (next 7 days)**: scheduled job minutes divided by a
  theoretical capacity of active bookable team members × 7 days × 12 operating
  hours. Time off, travel and planning-only capacity are not included; treat as
  directional.

## Recurring worker reliability

Last 30 days of `recurring_worker_runs` grouped by status, latest run status and
start time, and the count of active recurring plans whose `sync_status` is not
`fully_scheduled`, `synced` or `deferred`. A resolved sync alert is only
auto-resolved after a completed scheduled worker run supersedes the alert's
last-seen failure.

## Operational quality

Completed jobs in the last 90 days; jobs with at least one photo; checklist
completion percentage for completed jobs; and completed quality inspections
with their average score and follow-up count. Draft inspections are excluded.

## Profitability readiness

Profitability is deliberately **not** reported as complete profit. Known
approved payroll entries are reported when present. Payment processing fees,
cleaning supplies, vehicle/travel expenses and overhead are not recorded in
this ledger, so the report lists those missing cost categories and marks
`profitabilityReady: false`. Contribution after known labor is shown only when
approved payroll exists.
