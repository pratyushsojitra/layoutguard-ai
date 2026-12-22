# Operations Runbooks

## 1. Stuck Jobs
1. Inspect running/stuck jobs:
   ```sql
   SELECT id, kind, locked_by, lease_expires_at, attempts
   FROM app.jobs
   WHERE status = 'running' AND lease_expires_at < now();
   ```
2. The worker sweeper runs every 15s (`sweepExpiredLeases`). To manually requeue:
   ```sql
   UPDATE app.jobs SET status = 'queued', locked_by = NULL, lease_expires_at = NULL WHERE id = <job_id>;
   ```

## 2. Notification Backlog
1. Check pending count: `SELECT count(*) FROM app.notifications WHERE status = 'pending';`
2. Inspect dead-lettered notifications and verify webhook/SMTP connectivity; restart `layoutguard-worker.service` if outbox timer stalled.

## 3. Restore from Backup
1. Download encrypted pg_dump from R2 and decrypt with AES-256-GCM key (`scripts/restore-drill.mjs`).
2. Restore into a fresh database and run `pnpm db:test` + `pnpm preflight`.

## 4. Rotating `CHANNEL_ENCRYPTION_KEY`
1. Add `CHANNEL_ENCRYPTION_KEY_V2` to `/etc/layoutguard/api.env` and `/etc/layoutguard/worker.env`.
2. Re-encrypt channel secrets using `v2` (`key_version = 'v2'`).
3. Remove `V1` only after all rows have `key_version = 'v2'`.

## 5. Rotating `ADMIN_API_TOKEN` & `SESSION_HASH_PEPPER`
- `ADMIN_API_TOKEN`: update in `/etc/layoutguard/api.env` and restart `layoutguard-api.service` (separate from `SESSION_HASH_PEPPER` and `CHANNEL_ENCRYPTION_KEY_V1`).
- `SESSION_HASH_PEPPER`: rotating invalidates existing user sessions (users re-authenticate cleanly).

## 6. Migration Rollback Procedure
1. Never edit already-applied migrations.
2. Restore from pre-migration backup (`scripts/restore-drill.mjs`) or apply a forward compensating migration (`0017+`).
