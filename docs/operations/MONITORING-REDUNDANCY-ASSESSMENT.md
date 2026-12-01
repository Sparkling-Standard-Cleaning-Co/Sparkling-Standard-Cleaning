# Monitoring redundancy assessment - 2026-12-01

## Existing layers

| Layer | Coverage | Redundancy / limitation |
| --- | --- | --- |
| Cloudflare Pages deployment | Live site and Functions | Single Cloudflare account/project; no independent external uptime monitor verified |
| Booking availability monitor | Repeated availability failures, alerts, recovery | Notification path depends on Resend and configured department routing |
| Booking health workflow | Token-protected 2-hour probe with run-key deduplication | GitHub schedule execution; production workflow status is external |
| Local encrypted backups | Daily full/weekly restore test/6-hour health check | Windows host is a single local point of failure |
| Off-site backup copies | Private R2 + independent OneDrive copy | R2 and OneDrive are separate destinations; owner must verify credentials and retention |
| Admin Data & Storage | Backup status, archive list, signed downloads, isolated restore tests | Depends on the same Cloudflare project and owner login |
| Audit log | Administrative actions, delivery events, signing evidence | Retention and external export are owner-controlled |

## Assessment

The product has layered backup and availability monitoring, but not a fully independent
out-of-account uptime monitor or a second notification provider. The most important residual risks are:

1. A Cloudflare account/project outage affects both the website and the primary backup control UI.
2. Resend failure can suppress booking/backup alerts; the local backup health check is not a customer
   notification channel.
3. The GitHub booking-health schedule is an external dependency; its missed-run detection should be
   verified independently.
4. The local Windows backup host is a single physical/OS point of failure even though archives are
   copied off-site.
5. No independent synthetic transaction monitor outside Cloudflare was verified.

Recommended owner decisions: approve a free/low-cost external uptime check for the public homepage,
availability month endpoint and admin login page; confirm an independent backup-host failure plan;
and verify the backup monitor's alert destination monthly. No new service was purchased or enabled by
this assessment.
