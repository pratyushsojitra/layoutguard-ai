-- 0010_phase4_jobs_retention.sql (run as ra_migrator)
-- Phase 4 jobs, retention, and public audit isolation:
-- 1. Add lease_expires_at to public_audit.audits for stuck-audit recovery.
-- 2. Ensure daily_stats.bytes_stored exists.
-- 3. Grant DELETE on public_audit.audits to ra_worker for retention cleanup.

ALTER TABLE public_audit.audits
  ADD COLUMN IF NOT EXISTS lease_expires_at timestamptz;

CREATE INDEX IF NOT EXISTS public_audit_running_lease_idx
  ON public_audit.audits(status, lease_expires_at)
  WHERE status = 'running';

ALTER TABLE app.daily_stats
  ADD COLUMN IF NOT EXISTS bytes_stored bigint NOT NULL DEFAULT 0;

GRANT DELETE ON public_audit.audits TO ra_worker;
