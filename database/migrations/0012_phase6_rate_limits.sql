-- 0012_phase6_rate_limits.sql (run as ra_migrator)
-- Phase 6: Postgres-backed distributed rate limiter with atomic upsert and eviction.

CREATE TABLE IF NOT EXISTS app.rate_limit_buckets (
  key text PRIMARY KEY,
  tokens double precision NOT NULL,
  last_refill_ms bigint NOT NULL,
  expires_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS rate_limit_buckets_expires_idx ON app.rate_limit_buckets(expires_at);

GRANT SELECT, INSERT, UPDATE, DELETE ON app.rate_limit_buckets TO ra_dashboard;
