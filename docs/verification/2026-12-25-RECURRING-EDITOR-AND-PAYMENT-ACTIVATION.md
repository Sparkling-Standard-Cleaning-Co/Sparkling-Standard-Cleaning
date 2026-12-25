# 2026-12-25 recurring editor repair and production payment activation

## Scope

Owner-authorized completion of the production recurring-plan editor repair and
activation of the three production payment gates:

- `ADMIN_STRIPE_SAVED_CARDS_ENABLED`
- `ADMIN_STRIPE_OFF_SESSION_ENABLED`
- `ADMIN_STRIPE_AUTOMATIC_COLLECTION_ENABLED`

No customer-specific price, date, authorization, automatic-payment preference or
payment record was changed by verification.

## Root cause confirmed

Production plan `rec_1d809bc1-03b7-43c8-88ad-1a3e352e5091` was active at biweekly,
08:30, 240 minutes, `$200.00`, anchored `2026-12-18`, with 0 appointments and 0
occurrences. Its property has exact saved coordinates; its persisted error was
`2026-12-18:past_start_unscheduled`.

The old editor always sent every schedule field on Save, including that stale
anchor. The server treated any populated schedule field as a proposed schedule
change, ran `prepareRecurringScheduleChange`, rejected the past anchor without an
occurrence, and returned HTTP 409 with no `error` code. The client therefore fell
back to a generic HTTP 409 message. A price-only save could not complete while
the historical anchor needed owner review.

## Implemented

- Configuration-only saves no longer invoke destructive schedule revalidation or
  fail when the saved anchor is stale; they preserve plan dates and honestly show
  that scheduling still needs attention.
- Actual schedule/crew changes use the existing non-destructive prepared/apply
  workflow with snapshot rollback and future-occurrence preservation.
- Specific actionable responses now distinguish
  `recurring_anchor_in_past_unscheduled`, `recurring_assigned_crew_count`,
  `recurring_assigned_crew_unavailable` and `recurring_schedule_conflict`.
- Migration `0080_recurring_plan_assigned_crew.sql` adds optional
  `recurring_plans.assigned_team_member_ids`. Owner-selected crew must match crew
  size, be active/bookable/branch-compatible, and is passed to availability as
  `requiredResourceIds`. Empty selection keeps automatic roster assignment.
- Admin editor exposes the intended future start date, assigned crew checkboxes,
  stale-anchor warning and actionable messages. The plan card lists all three
  deployment payment gates in the customer billing workspace.
- New focused route and scheduling tests cover config-only save on a stale anchor,
  actionable past-anchor 409 without mutation, future-anchor resolution with pinned
  crew and preserved history, and crew-count rejection before external writes.

## Backup and database

- Pre-migration encrypted archive:
  `sparkling-standard-backup-2026-12-25T19-21-16-editor-release.ssbk`
- Archive bytes: **4,606,240**
- SHA-256:
  `1925938649e8d7a67eeb2c1b1d9fcefd3e2103d7bc93723c5d028f3a818ca8ee`
- Backup tool verification: integrity ok, 1 plaintext D1 SQL file (4,606,093
  bytes), 142 tables.
- Isolated restore succeeded; archive independently uploaded to OneDrive as
  archive, encrypted manifest and SHA-256 file, downloaded again and both local
  and downloaded archive hashes matched.
- Migration `0080_recurring_plan_assigned_crew.sql` applied to production after the
  verified backup; production is at **80 migrations**, 0 foreign-key violations.
- Production row counts preserved: 20 customers, 22 properties, 23 appointments,
  3 recurring plans (active/conflicted plan A remains unchanged pending owner
  date selection; plan B has 13 appointments/13 occurrences; cancelled plan C has
  8 appointments/9 occurrences).

## Payment gate readiness at activation

Before enabling and after deployment, production had:

- 0 `customer_payment_preferences`
- 0 `payment_authorizations`
- 0 `saved_payment_methods`
- 0 `payment_method_enrollments`
- 0 `card_charge_requests`
- 4 paid invoices (`$0` balance), 1 void invoice, 0 open/partially-paid/overdue
- 4 succeeded payments; no new payment, charge or customer notification created

Production Pages deployment configuration was updated with the three gates as
`plain_text` `"true"`. Deployment
`96790bb6-4542-4421-ab1c-e03543e3ca8` (source `0a4aeb9`, branch `main`) succeeded
with 34 production environment entries and all four Stripe admin gates `true`.
No preview `*.pages.dev` bypass or other security control was added or weakened.

## Production verification observed

- `https://sparkling-standard.com/` returned 200; `/admin/` returned 200.
- Unauthenticated `/api/admin/operations?view=recurring`, `/api/admin/customers`
  and `/api/admin/payment-authorizations` returned 401.
- Served admin JavaScript `/_astro/index.astro_astro_type_script_index_0_lang.CcBAiCpp.js`
  contains `Assigned crew (optional)`, `recurring_anchor_in_past_unscheduled`,
  `automatic collection` and `Save schedule`.
- Live property/plan data was not mutated; plan A still requires the owner to select
  the intended future service date in Admin -> Recurring Plans -> Edit schedule &
  recurring pricing and save. No customer-specific date or price was changed by
  this release.
- Authenticated owner-session UI click-through could not be performed without the
  owner's credentials; route-level production-equivalent tests and deployed asset
  inspection prove the handler and UI shipped. The owner's actual save is the
  remaining operational action for plan A.

## Validation commands

- `npm run verify`: `astro check` 0 errors; build 45 pages; validation 2,717 links.
- Full unit suite: 1,346 tests, 1,345 pass, 1 pre-existing skip, 0 fail.
- Focused recurring editor + automatic payments tests: 14/14 pass.
- Local browser recurring tests: `admin-manual-booking.test.mjs` 8/8 pass;
  `admin-usability-corrections.test.mjs` 2/2 pass after replacing stale hardcoded
  fixture dates with current relative dates.
- Initial GitHub Actions run `51836149564`: `validate` success; `browser` 303/304
  with the pre-existing hardcoded-date fixture timeout in
  `admin-usability-corrections.test.mjs:329`; corrected in the test-only follow-up
  commit.
