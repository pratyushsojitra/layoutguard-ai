-- 0006_billing.sql (run as ra_migrator)
-- Razorpay billing orders and plan upgrade function.

CREATE TABLE IF NOT EXISTS app.billing_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  plan text NOT NULL CHECK (plan IN ('solo', 'agency', 'team')),
  provider text NOT NULL DEFAULT 'razorpay' CHECK (provider IN ('razorpay')),
  razorpay_order_id text NOT NULL UNIQUE,
  razorpay_payment_id text,
  amount_paise integer NOT NULL CHECK (amount_paise > 0),
  currency text NOT NULL DEFAULT 'INR',
  status text NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'paid', 'failed')),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  paid_at timestamptz
);

CREATE INDEX IF NOT EXISTS billing_orders_ws_idx ON app.billing_orders (workspace_id, created_at DESC);

REVOKE ALL ON app.billing_orders FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON app.billing_orders TO ra_dashboard;

ALTER TABLE app.billing_orders ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS billing_orders_tenant_select ON app.billing_orders;
CREATE POLICY billing_orders_tenant_select ON app.billing_orders
  FOR SELECT TO ra_dashboard
  USING (
    workspace_id = (SELECT app.current_workspace_id())
    AND (SELECT app.has_role(workspace_id, ARRAY['owner', 'admin', 'member']::app.member_role[]))
  );

DROP POLICY IF EXISTS billing_orders_tenant_insert ON app.billing_orders;
CREATE POLICY billing_orders_tenant_insert ON app.billing_orders
  FOR INSERT TO ra_dashboard
  WITH CHECK (
    workspace_id = (SELECT app.current_workspace_id())
    AND (SELECT app.has_role(workspace_id, ARRAY['owner', 'admin']::app.member_role[]))
  );

DROP POLICY IF EXISTS billing_orders_tenant_update ON app.billing_orders;
CREATE POLICY billing_orders_tenant_update ON app.billing_orders
  FOR UPDATE TO ra_dashboard
  USING (
    workspace_id = (SELECT app.current_workspace_id())
    AND (SELECT app.has_role(workspace_id, ARRAY['owner', 'admin']::app.member_role[]))
  )
  WITH CHECK (workspace_id = (SELECT app.current_workspace_id()));

CREATE OR REPLACE FUNCTION app.billing_mark_order_paid(
  p_razorpay_order_id text,
  p_razorpay_payment_id text
) RETURNS TABLE (workspace_id uuid, plan text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, app, private, public AS $$
DECLARE
  v_ws uuid;
  v_plan text;
  v_ai_limit integer;
BEGIN
  UPDATE app.billing_orders
  SET status = 'paid',
      razorpay_payment_id = COALESCE(NULLIF(trim(p_razorpay_payment_id), ''), razorpay_payment_id),
      paid_at = COALESCE(paid_at, now())
  WHERE razorpay_order_id = p_razorpay_order_id
  RETURNING app.billing_orders.workspace_id, app.billing_orders.plan
  INTO v_ws, v_plan;

  IF v_ws IS NULL THEN
    RETURN;
  END IF;

  v_ai_limit := CASE v_plan
    WHEN 'solo' THEN 500
    WHEN 'agency' THEN 2000
    WHEN 'team' THEN 6000
    ELSE 100
  END;

  UPDATE app.workspaces
  SET plan = v_plan,
      monthly_ai_limit = v_ai_limit
  WHERE id = v_ws;

  RETURN QUERY SELECT v_ws, v_plan;
END $$;

REVOKE ALL ON FUNCTION app.billing_mark_order_paid(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.billing_mark_order_paid(text, text) TO ra_dashboard;
