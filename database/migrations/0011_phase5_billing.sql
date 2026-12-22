-- 0011_phase5_billing.sql (run as ra_migrator)
-- Phase 5 Razorpay billing: subscriptions, explicit period management, idempotent webhooks, GST invoices.

ALTER TABLE app.workspaces
  ADD COLUMN IF NOT EXISTS plan_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS gstin varchar(15);

CREATE TABLE IF NOT EXISTS app.billing_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES app.workspaces(id) ON DELETE CASCADE,
  razorpay_subscription_id text NOT NULL UNIQUE,
  plan text NOT NULL CHECK (plan IN ('solo', 'agency', 'team')),
  status text NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'active', 'cancelled', 'halted', 'expired')),
  current_start timestamptz,
  current_end timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS billing_subscriptions_ws_idx ON app.billing_subscriptions(workspace_id, created_at DESC);

CREATE TABLE IF NOT EXISTS app.billing_webhook_events (
  event_id text PRIMARY KEY,
  event_type text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);

CREATE SEQUENCE IF NOT EXISTS app.billing_invoice_seq START 1;

CREATE TABLE IF NOT EXISTS app.billing_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES app.workspaces(id) ON DELETE CASCADE,
  order_id uuid UNIQUE REFERENCES app.billing_orders(id) ON DELETE SET NULL,
  invoice_number text NOT NULL UNIQUE,
  gstin varchar(15),
  plan text NOT NULL,
  subtotal_paise integer NOT NULL,
  gst_paise integer NOT NULL,
  total_paise integer NOT NULL,
  currency text NOT NULL DEFAULT 'INR',
  issued_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS billing_invoices_ws_idx ON app.billing_invoices(workspace_id, issued_at DESC);

GRANT SELECT, INSERT, UPDATE ON app.billing_subscriptions TO ra_dashboard, ra_worker;
GRANT SELECT, INSERT ON app.billing_webhook_events TO ra_dashboard;
GRANT SELECT, INSERT ON app.billing_invoices TO ra_dashboard;
GRANT USAGE, SELECT ON SEQUENCE app.billing_invoice_seq TO ra_dashboard;

ALTER TABLE app.billing_subscriptions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS billing_subs_tenant_select ON app.billing_subscriptions;
CREATE POLICY billing_subs_tenant_select ON app.billing_subscriptions
  FOR SELECT TO ra_dashboard
  USING (workspace_id = (SELECT app.current_workspace_id()));

ALTER TABLE app.billing_invoices ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS billing_invoices_tenant_select ON app.billing_invoices;
CREATE POLICY billing_invoices_tenant_select ON app.billing_invoices
  FOR SELECT TO ra_dashboard
  USING (workspace_id = (SELECT app.current_workspace_id()));

CREATE OR REPLACE FUNCTION app.billing_mark_order_paid(
  p_razorpay_order_id text,
  p_razorpay_payment_id text,
  p_workspace_id uuid DEFAULT NULL,
  p_expected_amount_paise integer DEFAULT NULL,
  p_expected_currency text DEFAULT NULL
) RETURNS TABLE (workspace_id uuid, plan text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, app, private, public AS $$
DECLARE
  v_order_id uuid;
  v_ws uuid;
  v_plan text;
  v_amount integer;
  v_currency text;
  v_ai_limit integer;
  v_gstin varchar(15);
  v_inv_num text;
  v_subtotal integer;
  v_gst integer;
BEGIN
  SELECT o.id, o.workspace_id, o.plan, o.amount_paise, o.currency
  INTO v_order_id, v_ws, v_plan, v_amount, v_currency
  FROM app.billing_orders o
  WHERE o.razorpay_order_id = p_razorpay_order_id
    AND (p_workspace_id IS NULL OR o.workspace_id = p_workspace_id)
    AND (p_expected_amount_paise IS NULL OR o.amount_paise = p_expected_amount_paise)
    AND (p_expected_currency IS NULL OR upper(o.currency) = upper(p_expected_currency))
  FOR UPDATE;

  IF v_ws IS NULL THEN
    RETURN;
  END IF;

  UPDATE app.billing_orders
  SET status = 'paid',
      razorpay_payment_id = COALESCE(NULLIF(trim(p_razorpay_payment_id), ''), razorpay_payment_id),
      paid_at = COALESCE(paid_at, now())
  WHERE id = v_order_id;

  v_ai_limit := CASE v_plan
    WHEN 'solo' THEN 500
    WHEN 'agency' THEN 2000
    WHEN 'team' THEN 6000
    ELSE 100
  END;

  UPDATE app.workspaces
  SET plan = v_plan,
      monthly_ai_limit = v_ai_limit,
      plan_expires_at = GREATEST(COALESCE(plan_expires_at, now()), now()) + interval '30 days'
  WHERE id = v_ws
  RETURNING gstin INTO v_gstin;

  v_subtotal := round(v_amount / 1.18)::integer;
  v_gst := v_amount - v_subtotal;
  v_inv_num := 'LG-' || to_char(now() AT TIME ZONE 'UTC', 'YYYY') || '-' || lpad(nextval('app.billing_invoice_seq')::text, 5, '0');

  INSERT INTO app.billing_invoices
    (workspace_id, order_id, invoice_number, gstin, plan, subtotal_paise, gst_paise, total_paise, currency)
  VALUES
    (v_ws, v_order_id, v_inv_num, v_gstin, v_plan, v_subtotal, v_gst, v_amount, v_currency)
  ON CONFLICT (order_id) DO NOTHING;

  RETURN QUERY SELECT v_ws, v_plan;
END $$;

REVOKE ALL ON FUNCTION app.billing_mark_order_paid(text, text, uuid, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.billing_mark_order_paid(text, text, uuid, integer, text) TO ra_dashboard;
