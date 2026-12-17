# Operations Runbooks

## 1. Worker Stuck / Expired Leases
- `sweepExpiredLeases()` automatically requeues `running` jobs whose `lease_expires_at < now()`, up to `max_attempts`, then moves to `dead_letter`.
- Inspect dead-letter jobs: `SELECT id, kind, last_error_code, created_at FROM app.jobs WHERE status = 'dead_letter' ORDER BY created_at DESC LIMIT 20;`

## 2. Outbox Notification Backlog
- Inspect retry/dead-letter rows in `app.notifications`.
- Verify SMTP/Resend or `hooks.slack.com` connectivity and `CHANNEL_ENCRYPTION_KEY_V1`.

## 3. Rotate Compromised Session Pepper or Encryption Key
- Rotate `SESSION_HASH_PEPPER` (invalidates active CSRF tokens; users re-login) or add `CHANNEL_ENCRYPTION_KEY_V2` and re-encrypt `app.channels` rows in a controlled migration.

## 4. Database Restore Drill
- Weekly: restore latest encrypted `pg_dump` into a scratch Postgres 16 container and verify row counts + `pnpm db:test`.
