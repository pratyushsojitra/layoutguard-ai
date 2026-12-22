-- 0009_phase3_quotas.sql (run as ra_migrator)
-- Phase 3 cost & quota enforcement:
-- 1. Add 'analysis_skipped_quota' to app.run_status.
-- 2. Track per-workspace monthly AI counter and global daily AI budget table.
-- 3. Record token usage per check_run.

ALTER TYPE app.run_status ADD VALUE IF NOT EXISTS 'analysis_skipped_quota';

ALTER TABLE app.workspaces
  ADD COLUMN IF NOT EXISTS monthly_ai_used integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS monthly_ai_period date NOT NULL DEFAULT (date_trunc('month', now() AT TIME ZONE 'UTC'))::date;

ALTER TABLE app.check_runs
  ADD COLUMN IF NOT EXISTS ai_prompt_tokens integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS ai_completion_tokens integer NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS app.ai_global_daily_budget (
  day date PRIMARY KEY,
  calls_used integer NOT NULL DEFAULT 0 CHECK (calls_used >= 0),
  budget_limit integer NOT NULL DEFAULT 1000 CHECK (budget_limit >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE ON app.ai_global_daily_budget TO ra_worker;
GRANT SELECT ON app.ai_global_daily_budget TO ra_dashboard;
