-- 0008_phase2_detection.sql (run as ra_migrator)
-- Phase 2 detection quality:
-- 1. Store baseline console & network signatures for diffing "new" errors.
-- 2. Store per-project ignore_hosts and AES-256-GCM encrypted auth credentials.
-- 3. Support daily digest option on notification channels.

ALTER TABLE app.baselines
  ADD COLUMN IF NOT EXISTS console_signatures jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS network_signatures jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE app.projects
  ADD COLUMN IF NOT EXISTS ignore_hosts jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS auth_ciphertext bytea,
  ADD COLUMN IF NOT EXISTS auth_nonce bytea CHECK (auth_nonce IS NULL OR octet_length(auth_nonce) = 12),
  ADD COLUMN IF NOT EXISTS auth_key_version smallint;

ALTER TABLE app.channels
  ADD COLUMN IF NOT EXISTS digest_enabled boolean NOT NULL DEFAULT false;
