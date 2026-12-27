# Security, Session Intelligence and Governance Completion — 2026-12-26

## Security hardening (F-15)

- Production CSP in `public/_headers`:
  - removed `'unsafe-inline'` from `script-src`;
  - added `script-src-attr 'none'`;
  - retained approved first-party/Google Maps/GTM/Cloudflare/Turnstile origins and `style-src 'unsafe-inline'` only for runtime styles;
  - Astro build now emits external scripts (`assetsInlineLimit: 0`); build verification confirms zero inline executable scripts.
- Administrator session cookie migrated to `__Host-ss_ops` (`Secure`, `HttpOnly`, `SameSite=Strict`, `Path=/`, no `Domain`). The legacy `ss_ops` cookie name is accepted only on non-production hosts for local/test compatibility; production hosts require the hardened name.
- Administrator sessions store a non-identifying device label (`Chrome on Windows`, etc.) and a hashed network fingerprint; raw IP and user-agent strings are not displayed or stored as plaintext.
- Origin/Referer/Fetch-Metadata validation now rejects cross-origin or cross-site browser metadata for admin state changes and admin/portal auth POSTs, while preserving non-browser monitoring/script callers that send no browser origin metadata. Admin writes still require CSRF tokens.
- Portal cookie remains `__Host-ss_portal`; admin-auth hardening does not alter the operator login flow.

## Session and security-event intelligence

- `admin_security_events` records session creation, step-up session creation, failed sign-in, rate-limited sign-in, logout and session sign-out events with outcome, device label and hashed network/UA metadata.
- Admin Settings now shows:
  - active/recent administrator sessions with device, network fingerprint, sign-in, last seen, expiry and state;
  - security/sign-in history (owner sees all administrators; other roles see only their own account);
  - explicit `Sign out other sessions` remains available.
- Customer portal sessions show masked device labels and support revocation; portal audit records session/security/request/preference actions.

## First-party analytics and consent

- Consent-gated `/api/analytics` ingestion with closed event taxonomy and allowlisted metadata only.
- No raw IP, personal details, free text, query strings, card data or cross-site identifiers are stored. A random session cookie is hashed in D1; sessions are anonymous and 30-minute.
- Consent withdrawal clears the analytics cookie and marks the session revoked; server-side conversion recording only attaches to an active consented session.
- Funnel/source/campaign/top-page reporting appears in Admin → Reports, with CSV export. Server-confirmed conversion events are recorded from lead submission and checkout start without affecting business transactions when analytics fails.
- Consent registry export (`consents` CSV) and legal-hold/retention status are available in Data & Storage and Settings readiness. Retention cleanup policies remain draft with `automatic_cleanup = 0`.

## Readiness and configuration truth (F-08/F-12/F-14)

- Admin → Settings → **Deployment readiness and configuration truth** reports, without secret values:
  - whether Turnstile, Resend, Stripe, webhook secret, access vault key, private photo storage, photo token, backup control/status tokens and first-party analytics are configured;
  - payment gate booleans and the honest live-acceptance status;
  - per-branch effective calendar/origin source, saved-vs-environment mismatches and precedence notes;
  - latest backup runs, open incidents, recovery-key escrow status, open alerts, alert escalation policy, retention draft/active counts, legal holds and recent consent counts;
  - remaining setup instructions (for example Turnstile keys when absent).
- Branch operator readiness and configuration diagnostics remain available in Admin → Settings → Branches & Launch.

## Payment/authorization workflows

See `docs/operations/STRIPE-TEST-MODE-ACCEPTANCE-RUNBOOK.md`. Guided payment setup, plan-specific recurring authorization generation, link regeneration, signed-document reconciliation and portal saved-card/autopay controls are implemented and covered by isolated simulation tests.
