-- 0013_enable_rls_global_tables.sql (run as ra_migrator)
-- Ensure every table in app schema has RLS enabled per security invariant in database/tests/tests.sql.

ALTER TABLE app.ai_global_daily_budget ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ai_global_budget_all ON app.ai_global_daily_budget;
CREATE POLICY ai_global_budget_all ON app.ai_global_daily_budget
  FOR ALL TO ra_worker, ra_dashboard
  USING (true)
  WITH CHECK (true);

ALTER TABLE app.billing_webhook_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS billing_webhook_events_all ON app.billing_webhook_events;
CREATE POLICY billing_webhook_events_all ON app.billing_webhook_events
  FOR ALL TO ra_dashboard
  USING (true)
  WITH CHECK (true);

ALTER TABLE app.rate_limit_buckets ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS rate_limit_buckets_all ON app.rate_limit_buckets;
CREATE POLICY rate_limit_buckets_all ON app.rate_limit_buckets
  FOR ALL TO ra_dashboard
  USING (true)
  WITH CHECK (true);
