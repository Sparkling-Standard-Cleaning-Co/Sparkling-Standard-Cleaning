# Backup Recovery, Key Escrow and Clean-Machine Restore Readiness

**Status:** Engineering controls are in place; independent key custody and clean-machine restore rehearsal require owner participation and are tracked as F-14 (blocked on custody decision).

## Existing controls

- Encrypted off-site backup pipeline and admin Backup Control center.
- D1 exports, application R2 object backup, encrypted archive creation, R2 upload, OneDrive copy, archive verification and isolated restore tests.
- Backup status is exposed in Admin → Settings → **Deployment readiness** (latest `backup_runs`, open incidents, whether the backup control worker is configured) and in Admin → Data & Storage.
- Backup failures create/refresh critical operational incidents with owner/admin escalation and dedupe/reopen behavior.
- Retention cleanup remains manual/owner-approved; no draft retention policy deletes records.

## Owner actions required for F-14

1. **Recovery-key custody:** choose a secure escrow method outside the primary Windows profile (for example a sealed offline copy held by owner + counsel/co-custodian, or a secure password manager with emergency access). Record only a receipt/identifier of custody in private records — never store the key in the repository, D1, screenshots or reports.
2. **Recovery contacts:** document who can retrieve the escrowed `PHOTO_OWNER_TOKEN`/backup encryption key material and the Cloudflare/OneDrive credentials needed to download the archive.
3. **Clean-machine restore rehearsal (owner-authorized):** on a fresh machine/profile without the original DPAPI profile:
   - install Node 20+ and the repository at the release commit;
   - configure required decryption/recovery keys from escrow in the shell environment only;
   - download the latest complete encrypted archive from R2 or OneDrive and verify its published SHA-256;
   - decrypt/join parts using the documented backup scripts;
   - restore D1 into an isolated database and verify table/migration counts and `PRAGMA foreign_key_check`;
   - run read-only smoke checks and then destroy the isolated environment.
4. Record the rehearsal date, archive identity/hash, restore counts and any gaps in the private operations log.

## Why no blind production restore

New financial transactions, payments, signatures, appointments and customer activity created after a backup must not be erased by a blind restore. If a production data recovery is ever required:

1. Keep the current production D1 export as a separate snapshot.
2. Restore the chosen archive into an isolated database.
3. Export post-backup deltas from the current production (new/updated rows by `created_at`/`updated_at` or audit trail), review conflicts carefully, and reconcile into the restored copy with owner/finance approval.
4. Verify invoice/payment/signature/appointment record counts, foreign keys and financial invariants before switching traffic.
5. Preserve both snapshots; never overwrite the only copy of newer business activity.

## Current residual gap

No sealed recovery-key escrow receipt or clean-machine restore rehearsal has been recorded in D1. The owner-facing readiness dashboard reports this explicitly rather than claiming recovery readiness. Until completed, F-14 remains blocked on owner custody/device action.
