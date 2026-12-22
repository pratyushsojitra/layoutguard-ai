-- Migration 0018: Hardening fixes for ra_worker/ra_dashboard grants, RLS policies,
-- system metrics, Razorpay webhook SECURITY DEFINER handlers, and workspace member invitation.

-- 1. Missing privileges for ra_worker
GRANT INSERT, DELETE ON app.baselines TO ra_worker;
GRANT UPDATE (monthly_ai_used, monthly_ai_period) ON app.workspaces TO ra_worker;
GRANT UPDATE (consecutive_passes) ON app.monitored_pages TO ra_worker;
GRANT INSERT ON app.audit_logs TO ra_worker;
GRANT USAGE, SELECT ON SEQUENCE app.audit_logs_id_seq TO ra_worker;
GRANT SELECT, DELETE ON app.rate_limit_buckets TO ra_worker;

DROP POLICY IF EXISTS audit_worker_ins ON app.audit_logs;
CREATE POLICY audit_worker_ins ON app.audit_logs
  FOR INSERT TO ra_worker
  WITH CHECK (true);

DROP POLICY IF EXISTS rate_limit_buckets_worker_select ON app.rate_limit_buckets;
CREATE POLICY rate_limit_buckets_worker_select ON app.rate_limit_buckets
  FOR SELECT TO ra_worker
  USING (true);

DROP POLICY IF EXISTS rate_limit_buckets_worker_delete ON app.rate_limit_buckets;
CREATE POLICY rate_limit_buckets_worker_delete ON app.rate_limit_buckets
  FOR DELETE TO ra_worker
  USING (true);

-- 2. Missing privileges & RLS policies for ra_dashboard
GRANT UPDATE (gstin, billing_state) ON app.workspaces TO ra_dashboard;

DROP POLICY IF EXISTS billing_subs_tenant_insert ON app.billing_subscriptions;
CREATE POLICY billing_subs_tenant_insert ON app.billing_subscriptions
  FOR INSERT TO ra_dashboard
  WITH CHECK (
    workspace_id = (SELECT app.current_workspace_id())
    AND (SELECT app.has_role(workspace_id, ARRAY['owner', 'admin']::app.member_role[]))
  );

DROP POLICY IF EXISTS billing_subs_tenant_update ON app.billing_subscriptions;
CREATE POLICY billing_subs_tenant_update ON app.billing_subscriptions
  FOR UPDATE TO ra_dashboard
  USING (
    workspace_id = (SELECT app.current_workspace_id())
    AND (SELECT app.has_role(workspace_id, ARRAY['owner', 'admin']::app.member_role[]))
  )
  WITH CHECK (
    workspace_id = (SELECT app.current_workspace_id())
    AND (SELECT app.has_role(workspace_id, ARRAY['owner', 'admin']::app.member_role[]))
  );

-- 3. SECURITY DEFINER: System Metrics for /metrics under ra_dashboard
CREATE OR REPLACE FUNCTION app.get_system_metrics()
RETURNS TABLE (
  queue_depth bigint,
  oldest_age_sec integer,
  dead_letter_total bigint,
  pending_notifications bigint,
  ai_calls_today integer,
  sum_ms bigint,
  run_count bigint,
  le_1000 bigint,
  le_5000 bigint,
  le_15000 bigint,
  le_60000 bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app, public
AS $$
BEGIN
  RETURN QUERY
  SELECT
    (SELECT count(*) FROM app.jobs WHERE status = 'queued')::bigint AS queue_depth,
    (SELECT COALESCE(EXTRACT(EPOCH FROM (now() - min(available_at) FILTER (WHERE status = 'queued'))), 0)::int FROM app.jobs) AS oldest_age_sec,
    (SELECT count(*) FROM app.jobs WHERE status = 'dead_letter')::bigint AS dead_letter_total,
    (SELECT count(*) FROM app.notifications WHERE status = 'pending')::bigint AS pending_notifications,
    (SELECT COALESCE(
      (SELECT calls_used FROM app.ai_global_daily_budget WHERE day = (now() AT TIME ZONE 'UTC')::date),
      0
    ))::integer AS ai_calls_today,
    (SELECT COALESCE(SUM((diagnostics->>'loadTimeMs')::double precision), 0)::bigint FROM app.check_runs WHERE created_at > now() - interval '24 hours') AS sum_ms,
    (SELECT count(*) FROM app.check_runs WHERE created_at > now() - interval '24 hours')::bigint AS run_count,
    (SELECT count(*) FROM app.check_runs WHERE created_at > now() - interval '24 hours' AND (diagnostics->>'loadTimeMs')::double precision <= 1000)::bigint AS le_1000,
    (SELECT count(*) FROM app.check_runs WHERE created_at > now() - interval '24 hours' AND (diagnostics->>'loadTimeMs')::double precision <= 5000)::bigint AS le_5000,
    (SELECT count(*) FROM app.check_runs WHERE created_at > now() - interval '24 hours' AND (diagnostics->>'loadTimeMs')::double precision <= 15000)::bigint AS le_15000,
    (SELECT count(*) FROM app.check_runs WHERE created_at > now() - interval '24 hours' AND (diagnostics->>'loadTimeMs')::double precision <= 60000)::bigint AS le_60000;
END;
$$;

REVOKE ALL ON FUNCTION app.get_system_metrics() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.get_system_metrics() TO ra_dashboard;

-- 4. SECURITY DEFINER: Razorpay webhook handlers
CREATE OR REPLACE FUNCTION app.billing_webhook_activate_subscription(
  p_sub_id text,
  p_start timestamptz,
  p_end timestamptz,
  p_fallback_ws uuid,
  p_fallback_plan text
)
RETURNS TABLE (workspace_id uuid, plan text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app, public
AS $$
DECLARE
  v_ws uuid;
  v_plan text;
  v_ai_limit integer;
BEGIN
  UPDATE app.billing_subscriptions bs
  SET status = 'active',
      cancel_at_period_end = false,
      grace_period_ends_at = NULL,
      current_start = COALESCE(p_start, bs.current_start),
      current_end = COALESCE(p_end, bs.current_end),
      updated_at = now()
  WHERE bs.razorpay_subscription_id = p_sub_id
  RETURNING bs.workspace_id, bs.plan INTO v_ws, v_plan;

  v_ws := COALESCE(v_ws, p_fallback_ws);
  v_plan := COALESCE(v_plan, p_fallback_plan, 'solo');

  IF v_ws IS NOT NULL AND p_end IS NOT NULL THEN
    v_ai_limit := CASE v_plan
      WHEN 'team' THEN 6000
      WHEN 'agency' THEN 2000
      WHEN 'solo' THEN 500
      ELSE 100
    END;

    UPDATE app.workspaces
    SET plan = CASE WHEN v_plan IN ('starter', 'solo', 'agency', 'team') THEN v_plan ELSE 'solo' END,
        monthly_ai_limit = v_ai_limit,
        plan_expires_at = p_end
    WHERE id = v_ws;
  END IF;

  RETURN QUERY SELECT v_ws, v_plan;
END;
$$;

REVOKE ALL ON FUNCTION app.billing_webhook_activate_subscription(text, timestamptz, timestamptz, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.billing_webhook_activate_subscription(text, timestamptz, timestamptz, uuid, text) TO ra_dashboard;

CREATE OR REPLACE FUNCTION app.billing_webhook_cancel_subscription(p_sub_id text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app, public
AS $$
BEGIN
  UPDATE app.billing_subscriptions
  SET status = 'cancelled',
      cancel_at_period_end = true,
      updated_at = now()
  WHERE razorpay_subscription_id = p_sub_id;
END;
$$;

REVOKE ALL ON FUNCTION app.billing_webhook_cancel_subscription(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.billing_webhook_cancel_subscription(text) TO ra_dashboard;

CREATE OR REPLACE FUNCTION app.billing_webhook_expire_subscription(p_sub_id text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app, public
AS $$
DECLARE
  v_ws uuid;
BEGIN
  UPDATE app.billing_subscriptions
  SET status = 'expired',
      updated_at = now()
  WHERE razorpay_subscription_id = p_sub_id
  RETURNING workspace_id INTO v_ws;

  IF v_ws IS NOT NULL THEN
    UPDATE app.workspaces
    SET plan = 'starter',
        monthly_ai_limit = 100,
        plan_expires_at = NULL
    WHERE id = v_ws;
  END IF;

  RETURN v_ws;
END;
$$;

REVOKE ALL ON FUNCTION app.billing_webhook_expire_subscription(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.billing_webhook_expire_subscription(text) TO ra_dashboard;

CREATE OR REPLACE FUNCTION app.billing_webhook_payment_failed(p_order_id text, p_sub_id text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app, public
AS $$
BEGIN
  IF p_order_id IS NOT NULL AND length(p_order_id) > 0 THEN
    UPDATE app.billing_orders
    SET status = 'failed'
    WHERE razorpay_order_id = p_order_id AND status = 'created';
  END IF;

  IF p_sub_id IS NOT NULL AND length(p_sub_id) > 0 THEN
    UPDATE app.billing_subscriptions
    SET grace_period_ends_at = COALESCE(grace_period_ends_at, now() + interval '3 days'),
        updated_at = now()
    WHERE razorpay_subscription_id = p_sub_id;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION app.billing_webhook_payment_failed(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.billing_webhook_payment_failed(text, text) TO ra_dashboard;

CREATE OR REPLACE FUNCTION app.billing_webhook_process_refund(p_payment_id text, p_refund_amount integer)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app, public
AS $$
DECLARE
  v_ord RECORD;
  v_is_full boolean;
BEGIN
  SELECT id, workspace_id, amount_paise INTO v_ord
  FROM app.billing_orders
  WHERE razorpay_payment_id = p_payment_id AND status = 'paid'
  ORDER BY paid_at DESC
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  v_is_full := (p_refund_amount = 0 OR p_refund_amount >= v_ord.amount_paise);
  IF v_is_full THEN
    UPDATE app.billing_orders SET status = 'failed' WHERE id = v_ord.id;
    UPDATE app.workspaces
    SET plan = 'starter',
        monthly_ai_limit = 100,
        plan_expires_at = NULL
    WHERE id = v_ord.workspace_id;
  END IF;

  INSERT INTO app.audit_logs (workspace_id, action, resource_type, resource_id, metadata)
  VALUES (
    v_ord.workspace_id,
    CASE WHEN v_is_full THEN 'billing.full_refund' ELSE 'billing.partial_refund' END,
    'billing_order',
    v_ord.id,
    jsonb_build_object('paymentId', p_payment_id, 'refundAmount', p_refund_amount, 'orderAmount', v_ord.amount_paise)
  );

  RETURN v_ord.workspace_id;
END;
$$;

REVOKE ALL ON FUNCTION app.billing_webhook_process_refund(text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.billing_webhook_process_refund(text, integer) TO ra_dashboard;

-- 5. SECURITY DEFINER: Add workspace member by email
CREATE OR REPLACE FUNCTION app.add_workspace_member_by_email(
  p_ws uuid,
  p_email text,
  p_role app.member_role
)
RETURNS TABLE (user_id uuid, email text, display_name text, role app.member_role)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app, public
AS $$
DECLARE
  v_caller uuid := app.current_user_id();
  v_caller_role app.member_role;
  v_target RECORD;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED';
  END IF;

  SELECT wm.role INTO v_caller_role
  FROM app.workspace_members wm
  WHERE wm.workspace_id = p_ws AND wm.user_id = v_caller;

  IF v_caller_role IS NULL OR v_caller_role NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;

  IF p_role = 'owner' AND v_caller_role <> 'owner' THEN
    RAISE EXCEPTION 'ONLY_OWNER_CAN_ASSIGN_OWNER';
  END IF;

  SELECT u.id, u.email::text AS email, u.display_name
  INTO v_target
  FROM app.users u
  WHERE u.email = p_email::public.citext
    AND u.email_verified_at IS NOT NULL
    AND u.disabled_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'USER_NOT_FOUND_OR_UNVERIFIED';
  END IF;

  INSERT INTO app.workspace_members (workspace_id, user_id, role)
  VALUES (p_ws, v_target.id, p_role)
  ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = EXCLUDED.role;

  INSERT INTO app.audit_logs (workspace_id, actor_user_id, action, resource_type, resource_id, metadata)
  VALUES (
    p_ws,
    v_caller,
    'workspace.member_added',
    'user',
    v_target.id,
    jsonb_build_object('email', v_target.email, 'role', p_role::text)
  );

  RETURN QUERY SELECT v_target.id, v_target.email, v_target.display_name::text, p_role;
END;
$$;

REVOKE ALL ON FUNCTION app.add_workspace_member_by_email(uuid, text, app.member_role) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.add_workspace_member_by_email(uuid, text, app.member_role) TO ra_dashboard;
