-- 0003_rls_grants.sql (run as ra_migrator)
REVOKE ALL ON ALL TABLES IN SCHEMA app FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA private FROM PUBLIC, ra_dashboard, ra_worker, ra_public_audit;
REVOKE ALL ON ALL TABLES IN SCHEMA public_audit FROM PUBLIC, ra_dashboard, ra_worker;

-- ---------------- ra_dashboard (least-privilege tenant access) ----------------
GRANT SELECT ON
  app.workspaces, app.workspace_members, app.projects, app.monitored_pages,
  app.baselines, app.check_runs, app.visual_diffs, app.incidents,
  app.notifications, app.webhook_triggers, app.reports, app.audit_logs,
  app.daily_stats, app.jobs
TO ra_dashboard;

-- Channels: NEVER grant SELECT on secret_ciphertext / config_ciphertext / nonces to ra_dashboard.
GRANT SELECT (id, workspace_id, kind, name, enabled, created_at) ON app.channels TO ra_dashboard;
GRANT INSERT (workspace_id, kind, name, secret_ciphertext, secret_nonce, secret_key_version, config_ciphertext, config_nonce, config_key_version, enabled) ON app.channels TO ra_dashboard;
GRANT UPDATE (name, enabled, secret_ciphertext, secret_nonce, secret_key_version, config_ciphertext, config_nonce, config_key_version) ON app.channels TO ra_dashboard;
GRANT DELETE ON app.channels TO ra_dashboard;

GRANT UPDATE (name, timezone) ON app.workspaces TO ra_dashboard;
GRANT INSERT, UPDATE, DELETE ON app.projects, app.monitored_pages, app.webhook_triggers TO ra_dashboard;
GRANT INSERT ON app.baselines, app.check_runs, app.reports, app.audit_logs, app.jobs TO ra_dashboard;
GRANT UPDATE (status, resolved_at) ON app.incidents TO ra_dashboard;
GRANT UPDATE (revoked_at) ON app.reports TO ra_dashboard;

GRANT USAGE, SELECT ON SEQUENCE app.jobs_id_seq, app.audit_logs_id_seq TO ra_dashboard;

-- ---------------- ra_worker (cross-tenant by design, strictly bounded) ----------------
GRANT SELECT ON app.workspaces, app.projects, app.monitored_pages, app.baselines, app.channels TO ra_worker;
GRANT SELECT, INSERT, UPDATE ON app.check_runs, app.visual_diffs, app.incidents, app.notifications, app.daily_stats, app.jobs TO ra_worker;
GRANT UPDATE (next_run_at) ON app.monitored_pages TO ra_worker;
GRANT DELETE ON app.check_runs, app.visual_diffs TO ra_worker; -- retention cleanup
GRANT USAGE, SELECT ON SEQUENCE app.jobs_id_seq TO ra_worker;

-- ---------------- ra_public_audit (isolated schema only) ----------------
GRANT SELECT, INSERT, UPDATE ON public_audit.audits TO ra_public_audit;

-- ---------------- Enable RLS on all tenant tables ----------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'workspaces', 'workspace_members', 'projects', 'monitored_pages',
    'baselines', 'check_runs', 'visual_diffs', 'incidents',
    'channels', 'notifications', 'webhook_triggers', 'reports',
    'audit_logs', 'daily_stats', 'jobs'
  ] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;

-- ---------------- Tenant RLS policies for ra_dashboard ----------------
CREATE POLICY ws_read ON app.workspaces
  FOR SELECT TO ra_dashboard
  USING (id = (SELECT app.current_workspace_id()) AND (SELECT app.has_role(id, ARRAY['owner', 'admin', 'member']::app.member_role[])));

CREATE POLICY ws_upd ON app.workspaces
  FOR UPDATE TO ra_dashboard
  USING (id = (SELECT app.current_workspace_id()) AND (SELECT app.has_role(id, ARRAY['owner', 'admin']::app.member_role[])))
  WITH CHECK (id = (SELECT app.current_workspace_id()));

CREATE POLICY mem_read ON app.workspace_members
  FOR SELECT TO ra_dashboard
  USING (workspace_id = (SELECT app.current_workspace_id()) AND (SELECT app.has_role(workspace_id, ARRAY['owner', 'admin', 'member']::app.member_role[])));

DO $$
DECLARE t text;
BEGIN
  -- Read-only tables for all workspace members
  FOREACH t IN ARRAY ARRAY[
    'projects', 'monitored_pages', 'baselines', 'check_runs', 'visual_diffs',
    'incidents', 'channels', 'notifications', 'webhook_triggers', 'reports',
    'daily_stats', 'jobs'
  ] LOOP
    EXECUTE format($f$
      CREATE POLICY dash_read ON app.%I FOR SELECT TO ra_dashboard
      USING (workspace_id = (SELECT app.current_workspace_id())
        AND (SELECT app.has_role(workspace_id, ARRAY['owner', 'admin', 'member']::app.member_role[])))
    $f$, t);
  END LOOP;

  -- Admin/owner write policies
  FOREACH t IN ARRAY ARRAY['projects', 'monitored_pages', 'channels', 'webhook_triggers'] LOOP
    EXECUTE format($f$
      CREATE POLICY dash_ins ON app.%I FOR INSERT TO ra_dashboard
      WITH CHECK (workspace_id = (SELECT app.current_workspace_id())
        AND (SELECT app.has_role(workspace_id, ARRAY['owner', 'admin']::app.member_role[])))
    $f$, t);
    EXECUTE format($f$
      CREATE POLICY dash_upd ON app.%I FOR UPDATE TO ra_dashboard
      USING (workspace_id = (SELECT app.current_workspace_id())
        AND (SELECT app.has_role(workspace_id, ARRAY['owner', 'admin']::app.member_role[])))
      WITH CHECK (workspace_id = (SELECT app.current_workspace_id()))
    $f$, t);
    EXECUTE format($f$
      CREATE POLICY dash_del ON app.%I FOR DELETE TO ra_dashboard
      USING (workspace_id = (SELECT app.current_workspace_id())
        AND (SELECT app.has_role(workspace_id, ARRAY['owner', 'admin']::app.member_role[])))
    $f$, t);
  END LOOP;
END $$;

CREATE POLICY baselines_ins ON app.baselines FOR INSERT TO ra_dashboard
  WITH CHECK (workspace_id = (SELECT app.current_workspace_id())
    AND (SELECT app.has_role(workspace_id, ARRAY['owner', 'admin']::app.member_role[])));

CREATE POLICY check_runs_ins ON app.check_runs FOR INSERT TO ra_dashboard
  WITH CHECK (workspace_id = (SELECT app.current_workspace_id())
    AND (SELECT app.has_role(workspace_id, ARRAY['owner', 'admin', 'member']::app.member_role[])));

CREATE POLICY jobs_ins ON app.jobs FOR INSERT TO ra_dashboard
  WITH CHECK (workspace_id = (SELECT app.current_workspace_id())
    AND (SELECT app.has_role(workspace_id, ARRAY['owner', 'admin', 'member']::app.member_role[])));

CREATE POLICY incidents_upd ON app.incidents FOR UPDATE TO ra_dashboard
  USING (workspace_id = (SELECT app.current_workspace_id())
    AND (SELECT app.has_role(workspace_id, ARRAY['owner', 'admin', 'member']::app.member_role[])))
  WITH CHECK (workspace_id = (SELECT app.current_workspace_id()));

CREATE POLICY reports_ins ON app.reports FOR INSERT TO ra_dashboard
  WITH CHECK (workspace_id = (SELECT app.current_workspace_id())
    AND (SELECT app.has_role(workspace_id, ARRAY['owner', 'admin']::app.member_role[])));

CREATE POLICY reports_upd ON app.reports FOR UPDATE TO ra_dashboard
  USING (workspace_id = (SELECT app.current_workspace_id())
    AND (SELECT app.has_role(workspace_id, ARRAY['owner', 'admin']::app.member_role[])))
  WITH CHECK (workspace_id = (SELECT app.current_workspace_id()));

CREATE POLICY audit_read ON app.audit_logs FOR SELECT TO ra_dashboard
  USING (workspace_id = (SELECT app.current_workspace_id())
    AND (SELECT app.has_role(workspace_id, ARRAY['owner', 'admin']::app.member_role[])));

CREATE POLICY audit_ins ON app.audit_logs FOR INSERT TO ra_dashboard
  WITH CHECK (workspace_id = (SELECT app.current_workspace_id())
    AND actor_user_id = (SELECT app.current_user_id()));

-- ---------------- Explicit cross-tenant policies for ra_worker ----------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'workspaces', 'projects', 'monitored_pages', 'baselines', 'check_runs',
    'visual_diffs', 'incidents', 'channels', 'notifications', 'daily_stats', 'jobs'
  ] LOOP
    EXECUTE format('CREATE POLICY worker_all ON app.%I FOR ALL TO ra_worker USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;
