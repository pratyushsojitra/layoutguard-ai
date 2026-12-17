-- 0004_webhook_trigger_fn.sql (run as ra_migrator)
-- Allows unauthenticated POST /hooks/trigger/:token to enqueue checks ONLY for pages belonging
-- to the project explicitly bound to the matching enabled webhook trigger token hash.
CREATE OR REPLACE FUNCTION app.enqueue_webhook_trigger(p_token_hash bytea)
RETURNS TABLE (trigger_id uuid, queued_count integer)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, app, public AS $$
DECLARE
  v_trigger uuid;
  v_ws uuid;
  v_proj uuid;
  v_page record;
  v_run uuid;
  v_count integer := 0;
BEGIN
  SELECT t.id, t.workspace_id, t.project_id
  INTO v_trigger, v_ws, v_proj
  FROM app.webhook_triggers t
  JOIN app.projects p ON p.workspace_id = t.workspace_id AND p.id = t.project_id
  JOIN app.workspaces w ON w.id = t.workspace_id
  WHERE t.token_hash = p_token_hash
    AND t.enabled = true
    AND p.archived_at IS NULL
    AND w.deleted_at IS NULL;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  FOR v_page IN
    SELECT id FROM app.monitored_pages
    WHERE workspace_id = v_ws AND project_id = v_proj AND enabled = true
  LOOP
    INSERT INTO app.check_runs (workspace_id, page_id, status, trigger_source)
    VALUES (v_ws, v_page.id, 'queued', 'webhook')
    RETURNING id INTO v_run;

    INSERT INTO app.jobs (workspace_id, kind, payload, priority)
    VALUES (v_ws, 'check', jsonb_build_object('runId', v_run, 'pageId', v_page.id, 'isBaseline', false), 30);

    v_count := v_count + 1;
  END LOOP;

  RETURN QUERY SELECT v_trigger, v_count;
END $$;

REVOKE ALL ON FUNCTION app.enqueue_webhook_trigger(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.enqueue_webhook_trigger(bytea) TO ra_dashboard;
