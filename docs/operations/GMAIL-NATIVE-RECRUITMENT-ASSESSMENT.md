# Gmail-native recruitment acknowledgment assessment - 2026-12-01

## Current state

Direct email sent to `hiring@sparkling-standard.com` is **not automated**. No inbound mailbox
integration, Gmail API credentials, webhook, mailbox worker or resume-processing path exists.
Website applications and resume applications do receive the owner-approved branded acknowledgment
after durable storage.

## Gmail-native option

Google Workspace can provide a **vacation responder** or a filter/template response without changing
MX records or buying another provider. It can acknowledge a sender, but it is not an applicant
tracking integration.

Limitations that must be disclosed:
- Gmail vacation responses are normally sent only once per sender within a multi-day window, so
  repeated applications may not receive a second acknowledgment.
- It cannot create or update the website applicant record, deduplicate applications, store a resume,
  attach documents, classify a role, or provide the owner retry/delivery audit.
- It may respond to automated mail, mailing lists or unrelated senders unless the owner configures
  exclusions carefully.
- It cannot prove that a resume or application was received by the hiring workflow.
- It may expose a reply from the hiring mailbox; the owner must approve the exact wording and ensure
  it does not promise employment, pay or an interview.

## Recommended owner-approved procedure

1. Keep the existing Google Workspace MX and mailbox; do not change DNS.
2. In Gmail settings for `hiring@sparkling-standard.com`, set the vacation responder only during
   periods the owner wants direct-email acknowledgments, using the approved acknowledgment wording
   and a defined end date.
3. Add a filter for the intended subject/recipient pattern and exclude known automated senders where
   Gmail supports it. Do not auto-forward resumes to another provider.
4. Continue requiring website applications for the durable applicant record and resume handling.
5. Owner periodically reviews the hiring mailbox; direct-email applicants are manually entered or
   invited to the website form.
6. Record the owner approval date and exact wording in `docs/operations/EMAIL-ROUTING.md`.

This option has no new subscription and no API consumption. It is an acknowledgment convenience, not
an automated application intake.

## Durable alternative (not implemented)

A Gmail API integration would require an owner-authorized OAuth client or domain-delegated service
account, Gmail read/send scopes, a Cloudflare worker/poller, attachment and resume handling, D1
records, duplicate detection, audit and retention. That is a separate approved project with security
and operating-cost implications. It is not authorized by this assessment.
