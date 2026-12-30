-- 0020_dodo_payments_billing.sql
-- Adds Dodo Payments USD subscription & checkout columns alongside Razorpay billing,
-- plus SECURITY DEFINER webhook handlers for ra_dashboard.

ALTER TABLE app.billing_subscriptions
  ALTER COLUMN razorpay_subscription_id DROP NOT NULL;

ALTER TABLE app.billing_subscriptions
  ADD COLUMN IF NOT EXISTS provider text NOT NULL DEFAULT 'razorpay' CHECK (provider IN ('razorpay', 'dodo')),
  ADD COLUMN IF NOT EXISTS dodo_checkout_session_id text,
  ADD COLUMN IF NOT EXISTS dodo_subscription_id text,
  ADD COLUMN IF NOT EXISTS dodo_customer_id text;

CREATE UNIQUE INDEX IF NOT EXISTS billing_subs_dodo_checkout_uq
  ON app.billing_subscriptions (dodo_checkout_session_id)
  WHERE dodo_checkout_session_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS billing_subs_dodo_sub_uq
  ON app.billing_subscriptions (dodo_subscription_id)
  WHERE dodo_subscription_id IS NOT NULL;

-- 1. Activate / renew Dodo Payments subscription
CREATE OR REPLACE FUNCTION app.billing_dodo_activate_subscription(
  p_checkout_session_id text,
  p_sub_id text,
  p_customer_id text,
  p_period_end timestamptz
)
RETURNS TABLE (workspace_id uuid, plan text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app, public
AS $$
DECLARE
  v_id uuid;
  v_ws uuid;
  v_plan text;
  v_ai_limit integer;
BEGIN
  SELECT bs.id, bs.workspace_id, bs.plan
  INTO v_id, v_ws, v_plan
  FROM app.billing_subscriptions bs
  WHERE (p_sub_id IS NOT NULL AND length(p_sub_id) > 0 AND bs.dodo_subscription_id = p_sub_id)
     OR (p_checkout_session_id IS NOT NULL AND length(p_checkout_session_id) > 0 AND bs.dodo_checkout_session_id = p_checkout_session_id)
     OR (p_customer_id IS NOT NULL AND length(p_customer_id) > 0 AND bs.dodo_customer_id = p_customer_id)
  ORDER BY
    CASE
      WHEN p_sub_id IS NOT NULL AND length(p_sub_id) > 0 AND bs.dodo_subscription_id = p_sub_id THEN 1
      WHEN p_checkout_session_id IS NOT NULL AND length(p_checkout_session_id) > 0 AND bs.dodo_checkout_session_id = p_checkout_session_id THEN 2
      ELSE 3
    END,
    bs.updated_at DESC
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  UPDATE app.billing_subscriptions
  SET status = 'active',
      dodo_subscription_id = COALESCE(NULLIF(trim(p_sub_id), ''), dodo_subscription_id),
      dodo_customer_id = COALESCE(NULLIF(trim(p_customer_id), ''), dodo_customer_id),
      cancel_at_period_end = false,
      grace_period_ends_at = NULL,
      current_end = COALESCE(p_period_end, current_end),
      updated_at = now()
  WHERE id = v_id;

  v_ai_limit := CASE v_plan
    WHEN 'team' THEN 6000
    WHEN 'agency' THEN 2000
    WHEN 'solo' THEN 500
    ELSE 100
  END;

  UPDATE app.workspaces
  SET plan = CASE WHEN v_plan IN ('starter', 'solo', 'agency', 'team') THEN v_plan ELSE 'solo' END,
      monthly_ai_limit = v_ai_limit,
      plan_expires_at = COALESCE(p_period_end, GREATEST(COALESCE(plan_expires_at, now()), now()) + interval '30 days')
  WHERE id = v_ws;

  RETURN QUERY SELECT v_ws, v_plan;
END;
$$;

REVOKE ALL ON FUNCTION app.billing_dodo_activate_subscription(text, text, text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.billing_dodo_activate_subscription(text, text, text, timestamptz) TO ra_dashboard;

-- 2. Cancel Dodo Payments subscription (effective at period end)
CREATE OR REPLACE FUNCTION app.billing_dodo_cancel_subscription(p_sub_id text)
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
  WHERE dodo_subscription_id = p_sub_id;
END;
$$;

REVOKE ALL ON FUNCTION app.billing_dodo_cancel_subscription(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.billing_dodo_cancel_subscription(text) TO ra_dashboard;

-- 3. Mark Dodo Payments subscription past due with 7-day grace period
CREATE OR REPLACE FUNCTION app.billing_dodo_past_due_subscription(p_sub_id text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app, public
AS $$
BEGIN
  UPDATE app.billing_subscriptions
  SET grace_period_ends_at = COALESCE(grace_period_ends_at, now() + interval '7 days'),
      updated_at = now()
  WHERE dodo_subscription_id = p_sub_id;
END;
$$;

REVOKE ALL ON FUNCTION app.billing_dodo_past_due_subscription(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.billing_dodo_past_due_subscription(text) TO ra_dashboard;

-- 4. Expire or refund Dodo Payments subscription and downgrade workspace to starter
CREATE OR REPLACE FUNCTION app.billing_dodo_expire_or_refund_subscription(
  p_sub_id text,
  p_customer_id text,
  p_action text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, app, public
AS $$
DECLARE
  v_id uuid;
  v_ws uuid;
BEGIN
  SELECT bs.id, bs.workspace_id
  INTO v_id, v_ws
  FROM app.billing_subscriptions bs
  WHERE (p_sub_id IS NOT NULL AND length(p_sub_id) > 0 AND bs.dodo_subscription_id = p_sub_id)
     OR (p_customer_id IS NOT NULL AND length(p_customer_id) > 0 AND bs.dodo_customer_id = p_customer_id)
  ORDER BY
    CASE
      WHEN p_sub_id IS NOT NULL AND length(p_sub_id) > 0 AND bs.dodo_subscription_id = p_sub_id THEN 1
      ELSE 2
    END,
    bs.updated_at DESC
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  UPDATE app.billing_subscriptions
  SET status = 'expired',
      updated_at = now()
  WHERE id = v_id;

  UPDATE app.workspaces
  SET plan = 'starter',
      monthly_ai_limit = 100,
      plan_expires_at = NULL
  WHERE id = v_ws;

  INSERT INTO app.audit_logs (workspace_id, action, resource_type, resource_id, metadata)
  VALUES (
    v_ws,
    CASE WHEN p_action ILIKE '%refund%' THEN 'billing.dodo_refund' ELSE 'billing.dodo_expired' END,
    'billing_subscription',
    v_id,
    jsonb_build_object(
      'provider', 'dodo',
      'subscriptionId', p_sub_id,
      'customerId', p_customer_id,
      'event', p_action
    )
  );

  RETURN v_ws;
END;
$$;

REVOKE ALL ON FUNCTION app.billing_dodo_expire_or_refund_subscription(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.billing_dodo_expire_or_refund_subscription(text, text, text) TO ra_dashboard;
