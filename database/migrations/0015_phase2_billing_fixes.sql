-- 0015_phase2_billing_fixes.sql
-- Phase 2: Drop 2-arg billing_mark_order_paid overload, make 5-arg idempotent,
-- per-FY gap-free GST invoice sequence, subscription grace/cancel columns, and worker downgrade helper.

DROP FUNCTION IF EXISTS app.billing_mark_order_paid(text, text);

ALTER TABLE app.workspaces
  ADD COLUMN IF NOT EXISTS billing_state varchar(64);

ALTER TABLE app.billing_subscriptions
  ADD COLUMN IF NOT EXISTS cancel_at_period_end boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS grace_period_ends_at timestamptz;

ALTER TABLE app.billing_invoices
  ADD COLUMN IF NOT EXISTS billing_state varchar(64),
  ADD COLUMN IF NOT EXISTS sac_code varchar(16) NOT NULL DEFAULT '998314',
  ADD COLUMN IF NOT EXISTS cgst_paise integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS sgst_paise integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS igst_paise integer NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS app.billing_invoice_fy_seq (
  fy text PRIMARY KEY,
  last_seq integer NOT NULL DEFAULT 0
);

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
  v_status text;
  v_ai_limit integer;
  v_gstin varchar(15);
  v_state varchar(64);
  v_seller_state text := COALESCE(NULLIF(current_setting('app.seller_state', true), ''), 'KA');
  v_fy text;
  v_seq integer;
  v_inv_num text;
  v_subtotal integer;
  v_gst integer;
  v_cgst integer := 0;
  v_sgst integer := 0;
  v_igst integer := 0;
BEGIN
  SELECT o.id, o.workspace_id, o.plan, o.amount_paise, o.currency, o.status
  INTO v_order_id, v_ws, v_plan, v_amount, v_currency, v_status
  FROM app.billing_orders o
  WHERE o.razorpay_order_id = p_razorpay_order_id
    AND (p_workspace_id IS NULL OR o.workspace_id = p_workspace_id)
    AND (p_expected_amount_paise IS NULL OR o.amount_paise = p_expected_amount_paise)
    AND (p_expected_currency IS NULL OR upper(o.currency) = upper(p_expected_currency))
  FOR UPDATE;

  IF v_ws IS NULL THEN
    RETURN;
  END IF;

  -- Idempotency: if already paid, return immediately without extending expiry or consuming invoice sequence
  IF v_status = 'paid' THEN
    RETURN QUERY SELECT v_ws, v_plan;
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
  RETURNING gstin, billing_state INTO v_gstin, v_state;

  v_subtotal := round(v_amount / 1.18)::integer;
  v_gst := v_amount - v_subtotal;
  IF upper(COALESCE(v_state, '')) = upper(v_seller_state) THEN
    v_cgst := v_gst / 2;
    v_sgst := v_gst - v_cgst;
  ELSE
    v_igst := v_gst;
  END IF;

  -- Indian FY (Apr-Mar): e.g. FY2026 for Apr 2026 - Mar 2027
  v_fy := 'FY' || (
    CASE WHEN extract(month FROM (now() AT TIME ZONE 'Asia/Kolkata')) >= 4
      THEN extract(year FROM (now() AT TIME ZONE 'Asia/Kolkata'))::integer
      ELSE extract(year FROM (now() AT TIME ZONE 'Asia/Kolkata'))::integer - 1
    END
  )::text;

  INSERT INTO app.billing_invoice_fy_seq (fy, last_seq)
  VALUES (v_fy, 1)
  ON CONFLICT (fy) DO UPDATE SET last_seq = app.billing_invoice_fy_seq.last_seq + 1
  RETURNING last_seq INTO v_seq;

  v_inv_num := 'LG-' || v_fy || '-' || lpad(v_seq::text, 5, '0');

  INSERT INTO app.billing_invoices (
    workspace_id, order_id, invoice_number, gstin, billing_state, sac_code,
    plan, subtotal_paise, gst_paise, cgst_paise, sgst_paise, igst_paise, total_paise, currency
  )
  VALUES (
    v_ws, v_order_id, v_inv_num, v_gstin, v_state, '998314',
    v_plan, v_subtotal, v_gst, v_cgst, v_sgst, v_igst, v_amount, v_currency
  )
  ON CONFLICT (order_id) DO NOTHING;

  RETURN QUERY SELECT v_ws, v_plan;
END;
$$;

REVOKE ALL ON FUNCTION app.billing_mark_order_paid(text, text, uuid, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.billing_mark_order_paid(text, text, uuid, integer, text) TO ra_dashboard;

CREATE OR REPLACE FUNCTION app.worker_downgrade_expired_workspaces()
RETURNS TABLE (workspace_id uuid, workspace_name text, owner_email text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, public
AS $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT w.id, w.name::text AS wname,
           (SELECT u.email::text FROM app.workspace_members wm
            JOIN app.users u ON u.id = wm.user_id
            WHERE wm.workspace_id = w.id AND wm.role = 'owner'
            LIMIT 1) AS oemail
    FROM app.workspaces w
    WHERE w.plan <> 'starter'
      AND w.plan_expires_at IS NOT NULL
      AND w.plan_expires_at < now()
    FOR UPDATE OF w SKIP LOCKED
  LOOP
    UPDATE app.workspaces
    SET plan = 'starter', monthly_ai_limit = 100, plan_expires_at = NULL
    WHERE id = r.id;

    UPDATE app.monitored_pages mp
    SET enabled = false
    WHERE mp.id IN (
      SELECT mp2.id FROM app.monitored_pages mp2
      WHERE mp2.workspace_id = r.id AND mp2.enabled = true
      ORDER BY mp2.created_at ASC, mp2.id ASC
      OFFSET 3
    );

    -- Pause schedules more frequent than starter daily interval (1440m)
    UPDATE app.monitored_pages mp
    SET schedule_cron = '0 0 * * *'
    WHERE mp.workspace_id = r.id AND mp.schedule_cron IS NOT NULL AND mp.schedule_cron <> '0 0 * * *';

    workspace_id := r.id;
    workspace_name := r.wname;
    owner_email := r.oemail;
    RETURN NEXT;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION app.worker_downgrade_expired_workspaces() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.worker_downgrade_expired_workspaces() TO ra_worker;
