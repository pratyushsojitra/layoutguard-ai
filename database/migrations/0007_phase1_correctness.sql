-- 0007_phase1_correctness.sql (run as ra_migrator)
-- Phase 1 correctness schema additions:
-- 1. Add 'baseline_created' to app.run_status so initial baselines are never mislabeled 'passed'.
-- 2. Track created_by on app.monitored_pages for scheduled initial baseline attribution.
-- 3. Make visual_diffs retries idempotent with UNIQUE (run_id, viewport) + run_id index.

ALTER TYPE app.run_status ADD VALUE IF NOT EXISTS 'baseline_created';

ALTER TABLE app.monitored_pages
  ADD COLUMN IF NOT EXISTS created_by uuid REFERENCES app.users(id);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'visual_diffs_run_viewport_uniq'
  ) THEN
    ALTER TABLE app.visual_diffs
      ADD CONSTRAINT visual_diffs_run_viewport_uniq UNIQUE (run_id, viewport);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS visual_diffs_run_idx ON app.visual_diffs(run_id);
