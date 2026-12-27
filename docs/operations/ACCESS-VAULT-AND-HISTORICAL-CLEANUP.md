# Encrypted Property Access Vault — Operations and Historical Cleanup Plan

**Status:** Implemented on `production-safe`; requires `PROPERTY_ACCESS_VAULT_KEY` in the deployment environment before use. Encryption is fail-closed without a valid 32-byte key.

## What changed

- Public intake already removed access-code collection; ordinary public/facility forms must never ask for door, gate, alarm, lockbox or keypad codes.
- Ordinary property instructions (`access_notes`, `parking_notes`) remain ordinary text. Door/alarm/lockbox credentials must be stored only in the encrypted vault.
- New tables:
  - `property_access_vault` — AES-256-GCM ciphertext, IV, key version, method, label, status, expiry, purge-after timestamp, reveal counters. No plaintext secret is stored.
  - `property_access_reveals` — short-lived single-use reveal tokens (stored hashed, 120-second expiry).
  - `property_access_audit` — append-only metadata audit of create/update/revoke/reveal-grant/reveal/expire events (no secret values).
- Admin UI: **Customers → open customer workspace → Properties → Secure access vault**. Create/update/revoke is available to `customer.write`; owner-only reveal creates a single-use token, consumes it once, shows the secret for at most 60 seconds, and audits both steps.
- Assigned crew: `/api/employee/me` returns only vault metadata for their assigned jobs. Reveal requires:
  - assignment to the specific appointment;
  - the vault entry must belong to that appointment's property;
  - the appointment must not be cancelled/no-show/completed;
  - the current time must be within 2 hours before start through 4 hours after scheduled end (or while `in_progress`);
  - single-use token consumed and audited.
- Redaction:
  - Customer list/detail and property APIs return access/parking fields as empty for every role except owner.
  - Request detail no longer selects property access notes.
  - Commercial list/facility APIs blank access/parking fields for non-owners.
  - Employee job payloads no longer copy legacy lead `access_notes` into instructions.
  - Ordinary API responses and client payloads never include ciphertext, IV or reveal tokens except the one-time reveal result.
- Historical sensitive-data scan (read-only, owner-only via `/api/admin/access-vault?view=scan`) reports suspected legacy credentials in properties, recurring plans and lead payloads without changing records.

## Key management

- `PROPERTY_ACCESS_VAULT_KEY`: 32 bytes encoded as base64, base64url or 64-hex characters. Keep it only in Cloudflare deployment secrets; never commit it or expose it in browser bundles.
- `PROPERTY_ACCESS_VAULT_KEY_VERSION` (optional integer, default 1) is recorded with each vault row. Rotating keys requires decrypting/re-encrypting active entries with a controlled migration; do not change the key without a rotation plan.
- Missing or malformed key: create/update-with-secret and reveal fail with `503 access_vault_key_unavailable`; existing metadata remains viewable.

## Historical cleanup plan (not executed on production)

1. Run the read-only scan from the owner console for both branches. Export the findings list privately.
2. For each suspected property/recurring plan/lead credential:
   - Confirm the legitimate current access method with the customer before storing anything new.
   - Create a vault entry only when needed for active service; set an expiry and purge-after date where appropriate.
   - Replace the plaintext field with ordinary non-secret instructions (for example "Lockbox at front porch — reveal in vault") or clear it.
   - Revoke expired vault entries after service or cancellation.
3. Do not bulk-delete historical signed PDFs or executed agreements. If a signed document contains an obsolete credential, preserve the executed record for legal evidence and follow the documented redaction/supersession process with owner/counsel approval.
4. Run `purge_expired` dry-run first (`POST /api/admin/access-vault {action:'purge_expired', dryRun:true}`), then real purge only for entries already expired/revoked past `purge_after`. This clears ciphertext/IV for eligible vault rows only and never touches historical signed documents.
5. Record the completed cleanup date, scope and counts in the private operations log. Verify that post-service access secrets remaining in active vault rows = 0.

## Tests

- `tests/property-access-vault.test.ts`: fail-closed key validation; ciphertext-only storage; metadata redaction; owner-only reveal; single-use 2-minute token; branch isolation; assigned-crew service-window enforcement; read-only historical scan; expired purge.
- `tests/employee-field-ops.test.ts`: assignment-scoped access metadata and employee job workflows.
