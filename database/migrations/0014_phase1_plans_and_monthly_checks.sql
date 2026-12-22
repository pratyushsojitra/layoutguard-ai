-- 0014_phase1_plans_and_monthly_checks.sql
-- Phase 1: Monthly scheduled check counter, skipped_quota status, paused pages count, and bounded job index.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_enum
    WHERE enumtypid = 'app.run_status'::regtype AND enumlabel = 'skipped_quota'
  ) THEN
    ALTER TYPE app.run_status ADD VALUE 'skipped_quota';
  END IF;
END $$;

ALTER TABLE app.workspaces
  ADD COLUMN IF NOT EXISTS paused_pages_count integer NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS app.workspace_monthly_checks (
  workspace_id uuid NOT NULL REFERENCES app.workspaces(id) ON DELETE CASCADE,
  period_month date NOT NULL,
  checks_used integer NOT NULL DEFAULT 0 CHECK (checks_used >= 0),
  notified_at timestamptz,
  PRIMARY KEY (workspace_id, period_month)
);

ALTER TABLE app.workspace_monthly_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.workspace_monthly_checks FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS workspace_monthly_checks_tenant_all ON app.workspace_monthly_checks;
CREATE POLICY workspace_monthly_checks_tenant_all ON app.workspace_monthly_checks
  USING (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid)
  WITH CHECK (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid);

GRANT SELECT ON app.workspace_monthly_checks TO ra_dashboard;

CREATE OR REPLACE FUNCTION app.worker_consume_monthly_check(p_workspace_id uuid, p_limit integer)
RETURNS TABLE (allowed boolean, should_notify boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public
AS $$
DECLARE
  v_period date := (date_trunc('month', now() AT TIME ZONE 'UTC'))::date;
  v_used integer;
  v_notified timestamptz;
BEGIN
  PERFORM set_config('app.workspace_id', p_workspace_id::text, true);

  INSERT INTO app.workspace_monthly_checks (workspace_id, period_month, checks_used)
  VALUES (p_workspace_id, v_period, 0)
  ON CONFLICT (workspace_id, period_month) DO NOTHING;

  UPDATE app.workspace_monthly_checks
  SET checks_used = checks_used + 1
  WHERE workspace_id = p_workspace_id
    AND period_month = v_period
    AND checks_used < p_limit
  RETURNING checks_used INTO v_used;

  IF v_used IS NOT NULL THEN
    RETURN QUERY SELECT true, false;
    RETURN;
  END IF;

  UPDATE app.workspace_monthly_checks
  SET notified_at = now()
  WHERE workspace_id = p_workspace_id
    AND period_month = v_period
    AND notified_at IS NULL
  RETURNING notified_at INTO v_notified;

  RETURN QUERY SELECT false, (v_notified IS NOT NULL);
END;
$$;

REVOKE ALL ON FUNCTION app.worker_consume_monthly_check(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.worker_consume_monthly_check(uuid, integer) TO ra_worker;

CREATE INDEX IF NOT EXISTS jobs_queued_priority_avail_idx
  ON app.jobs (priority ASC, available_at ASC, id ASC)
  WHERE status = 'queued';

CREATE OR REPLACE FUNCTION app.worker_set_paused_pages_count(p_workspace_id uuid, p_count integer)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = app, public
AS $$
  UPDATE app.workspaces
  SET paused_pages_count = p_count
  WHERE id = p_workspace_id AND paused_pages_count <> p_count;
$$;

REVOKE ALL ON FUNCTION app.worker_set_paused_pages_count(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.worker_set_paused_pages_count(uuid, integer) TO ra_worker;
