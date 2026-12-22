-- 0016_phase3_5_artifacts_incidents.sql
-- Phase 3, 4, 5: app.artifacts byte tracking, SPA wait options, incident auto_resolved & consecutive_passes.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_type WHERE typname = 'incident_status' AND typnamespace = 'app'::regnamespace) THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_enum
      WHERE enumtypid = 'app.incident_status'::regtype AND enumlabel = 'auto_resolved'
    ) THEN
      ALTER TYPE app.incident_status ADD VALUE 'auto_resolved';
    END IF;
  END IF;
END $$;

ALTER TABLE app.monitored_pages
  ADD COLUMN IF NOT EXISTS consecutive_passes integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS wait_for_selector text,
  ADD COLUMN IF NOT EXISTS wait_ms integer;

ALTER TABLE app.incidents
  ADD COLUMN IF NOT EXISTS last_reminded_at timestamptz;

CREATE TABLE IF NOT EXISTS app.artifacts (
  key text PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES app.workspaces(id) ON DELETE CASCADE,
  run_id uuid REFERENCES app.check_runs(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('baseline', 'current', 'diff', 'public_preview')),
  bytes bigint NOT NULL CHECK (bytes >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS artifacts_ws_created_idx ON app.artifacts(workspace_id, created_at ASC);

GRANT SELECT, INSERT, DELETE ON app.artifacts TO ra_worker;
GRANT SELECT ON app.artifacts TO ra_dashboard;

CREATE OR REPLACE FUNCTION app.worker_reconcile_bytes_stored()
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = app, public
AS $$
  INSERT INTO app.daily_stats (workspace_id, day, bytes_stored)
  SELECT w.id,
         (now() AT TIME ZONE 'UTC')::date,
         COALESCE((SELECT sum(a.bytes)::bigint FROM app.artifacts a WHERE a.workspace_id = w.id), 0)
  FROM app.workspaces w
  WHERE w.deleted_at IS NULL
  ON CONFLICT (workspace_id, day)
  DO UPDATE SET bytes_stored = EXCLUDED.bytes_stored;
$$;

REVOKE ALL ON FUNCTION app.worker_reconcile_bytes_stored() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.worker_reconcile_bytes_stored() TO ra_worker;

CREATE OR REPLACE FUNCTION app.worker_prune_old_jobs_and_notifications()
RETURNS TABLE (jobs_deleted integer, notifications_deleted integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public
AS $$
DECLARE
  v_jobs integer;
  v_notifs integer;
BEGIN
  DELETE FROM app.jobs
  WHERE status = 'succeeded' AND finished_at < now() - interval '7 days';
  GET DIAGNOSTICS v_jobs = ROW_COUNT;

  DELETE FROM app.notifications
  WHERE status = 'sent' AND sent_at < now() - interval '30 days';
  GET DIAGNOSTICS v_notifs = ROW_COUNT;

  RETURN QUERY SELECT v_jobs, v_notifs;
END;
$$;

REVOKE ALL ON FUNCTION app.worker_prune_old_jobs_and_notifications() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.worker_prune_old_jobs_and_notifications() TO ra_worker;
