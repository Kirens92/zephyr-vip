# Backup and Restore Runbook

## Scope and current state (reviewed 2026-12-09)

This document describes the existing SQLite backup behavior and the safe restore sequence. It does not claim that an off-site backup provider is configured.

- The application uses Node.js `node:sqlite` and stores its database at `DB_FILE`, defaulting to `/app/data/zephyr.db` in the container.
- The Docker image declares `/app/data` as a persistent volume. The same directory contains uploads and the `backups/` directory.
- `lib/trust.js` creates a local SQLite snapshot with `VACUUM INTO`, at most once per 24 hours, and supports a manual admin-triggered snapshot.
- Local snapshot files are named `zephyr-YYYYMMDD-HHMMSS.db`.
- Retention is configurable in the admin safety settings, clamped to 3–90 files, default 14. Old local files are removed after a new local snapshot succeeds.
- The current backup files are plain SQLite files. The reviewed implementation does not encrypt backup files or upload them to off-site storage.
- The admin download endpoint reads the complete backup file into process memory before sending it. This is acceptable only for modest database sizes; it is not a scalable streaming download design.
- The admin health endpoint reports the local backup count and last local backup time. It does not prove that a backup is restorable or stored off-site.

## Operational implications

1. A persistent volume protects against container replacement, not VPS loss, volume loss, host compromise, or accidental deletion.
2. A local backup on the same volume is not an independent disaster-recovery copy.
3. The current retention policy is local-only. It must not be treated as an off-site retention policy.
4. The current backup timestamp records local snapshot completion, not remote upload or restore verification.
5. The database is configured for WAL mode. Do not copy only the live `zephyr.db` file while the application is running. Use the existing `VACUUM INTO` snapshot or stop the application cleanly before taking a filesystem copy.

## Safe manual restore (maintenance window)

Do not perform a restore against a running production process.

1. Put the site into maintenance mode at the reverse proxy, or otherwise prevent new requests.
2. Stop the application container in Coolify. Do not delete the persistent volume.
3. Confirm the selected backup file exists and has a non-zero size.
4. Copy the current database to a separate rollback filename before replacing anything:
   `cp -a /app/data/zephyr.db /app/data/zephyr.db.pre-restore`
5. Copy the selected snapshot to a temporary file in the same data directory, then run an integrity check against that temporary file:
   ```sh
   cp -a /app/data/backups/zephyr-YYYYMMDD-HHMMSS.db /app/data/restore-check.db
   node -e "const {DatabaseSync}=require('node:sqlite'); const d=new DatabaseSync('/app/data/restore-check.db',{readOnly:true}); console.log(d.prepare('PRAGMA integrity_check').all()); d.close();"
   ```
   The expected result is a single row containing `ok`. If it is not, stop; do not replace the production database.
6. Replace the database file only after the integrity check succeeds:
   `cp -a /app/data/restore-check.db /app/data/zephyr.db`
7. Remove stale WAL/SHM sidecars only while the application is stopped and only after preserving them with the pre-restore copy if they exist. Never delete sidecars from a running database.
8. Start the container and verify the health endpoint, admin login, user data, giveaway history, and a read-only giveaway proof page. Do not initiate or rerun a draw as a restore test.
9. Re-enable public traffic only after these checks pass. Keep the pre-restore copy until the restored instance has been accepted.

The commands above assume the default container paths. If `DB_FILE` is customized, use its actual path and keep the temporary restore file on the same filesystem.

## Off-site backup design requirements (not implemented by this documentation commit)

The next implementation should be optional and provider-neutral, using an S3-compatible object-storage API with path-style addressing. It should:

- Encrypt every backup client-side with AES-256-GCM using a dedicated key supplied through Coolify environment variables; never reuse `ADMIN_TOKEN` or `SECRET_KEY` as the backup encryption key.
- Include a versioned authenticated envelope containing the algorithm/version, nonce, authentication tag, creation timestamp, original filename, and ciphertext checksum. Never store the encryption key with the object.
- Upload only after the local `VACUUM INTO` snapshot is complete. Verify the remote object with a signed HEAD request and matching size/checksum metadata before marking the remote copy successful.
- Keep local snapshots if remote upload or verification fails. Do not prune local snapshots on a failed remote operation.
- Keep remote retention separate from local retention. Configure object lifecycle retention in the storage provider and document it; do not silently delete remote objects from the application.
- Expose distinct status fields for local snapshot, remote upload, and remote verification. A local backup timestamp must never be presented as proof of off-site success.
- Provide a restore/decryption utility and a disposable-database restore test. Document key escrow/recovery separately; losing the encryption key makes encrypted backups unrecoverable.
- Avoid changing giveaway, seed, HMAC, or Provably Fair code.

## Required production configuration before enabling remote copies

No credentials or storage endpoint are included in this repository. Configure secrets only in Coolify after the implementation has been reviewed and tested:

- S3-compatible endpoint URL (HTTPS)
- bucket name
- region
- access key ID
- secret access key
- dedicated 32-byte backup encryption key (stored separately in a secure password manager/offline escrow)

The first rollout should upload a test backup, verify its remote metadata, download and decrypt it into a disposable location, run SQLite `PRAGMA integrity_check`, and only then enable scheduled off-site backups. Keep the local backup mechanism active throughout rollout.
