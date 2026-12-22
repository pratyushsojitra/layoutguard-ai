-- 0017_enable_rls_new_tables.sql
-- Enable RLS on app.artifacts and app.billing_invoice_fy_seq so tests.sql passes.

ALTER TABLE app.artifacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.artifacts FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS artifacts_tenant_select ON app.artifacts;
CREATE POLICY artifacts_tenant_select ON app.artifacts
  FOR SELECT TO ra_dashboard
  USING (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid);

DROP POLICY IF EXISTS artifacts_worker_all ON app.artifacts;
CREATE POLICY artifacts_worker_all ON app.artifacts
  FOR ALL TO ra_worker
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS artifacts_migrator_all ON app.artifacts;
CREATE POLICY artifacts_migrator_all ON app.artifacts
  FOR ALL TO ra_migrator
  USING (true)
  WITH CHECK (true);

ALTER TABLE app.billing_invoice_fy_seq ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.billing_invoice_fy_seq FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS billing_invoice_fy_seq_all ON app.billing_invoice_fy_seq;
CREATE POLICY billing_invoice_fy_seq_all ON app.billing_invoice_fy_seq
  FOR ALL
  USING (true)
  WITH CHECK (true);
