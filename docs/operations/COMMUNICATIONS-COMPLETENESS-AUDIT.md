# Transactional communications completeness audit - 2026-12-01

## Covered transactional events

| Event | Code path | Delivery/evidence |
| --- | --- | --- |
| Lead/estimate request to owner | `functions/api/lead.ts`, `src/lib/forms/owner-email.ts` | Web3Forms fallback, Resend department routing, delivery records |
| Customer request confirmation | `src/lib/forms/customer-email.ts`, `customer-confirmation.ts` | Resend, reply-to, failure copy |
| Invoice email/PDF | `src/lib/invoicing/invoice-email.ts`, `invoice-document.ts` | Resend attachment, preview, idempotent send |
| Invoice payment receipt | `src/lib/invoicing/invoice-receipt.ts` | Idempotent receipt event |
| Document signing link | `src/lib/documents/service.ts`, notifications | Resend, token expiry, reminders |
| Executed agreement copy | `src/lib/documents/notifications.ts` | Owner/customer outbox, retry/idempotency |
| Review invitation | `src/lib/reviews/email.ts`, delivery worker | Owner-gated, suppressed when disabled |
| Portal access | `src/lib/portal/service.ts` | Passwordless link, single use, no account enumeration |
| Backup/booking operational alerts | `src/lib/admin/communications.ts`, backup monitor | Dedupe, escalation, delivery events |
| Employment acknowledgment | `src/lib/careers-email.ts`, `functions/api/careers-application.ts` | Approved wording, parallel delivery, retry |
| Failed-email retry queue | Admin communications | Owner retry/discard |

## Gaps and limits

- Direct email to `hiring@sparkling-standard.com` is not ingested or acknowledged automatically.
  Gmail-native options and limits are assessed in `docs/operations/GMAIL-NATIVE-RECRUITMENT-ASSESSMENT.md`.
- SMS delivery depends on the owner-confirmed SMS provider/configuration; no live SMS was sent by this
  audit.
- Resend is the single transactional email provider. A provider outage is recorded and retryable but
  there is no secondary email provider.
- No live customer message was sent during this audit. The completeness conclusion is based on source,
  existing tests and delivery-event behavior, not inbox receipt.

No additional subscription or provider was added.
