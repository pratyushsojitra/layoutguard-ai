-- 0001_schema.sql (run as ra_migrator)
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;
CREATE EXTENSION IF NOT EXISTS citext WITH SCHEMA public;

CREATE TYPE app.member_role AS ENUM ('owner', 'admin', 'member');
CREATE TYPE app.run_status AS ENUM (
  'queued',
  'running',
  'passed',
  'passed_noise_ignored',
  'regression',
  'analysis_failed',
  'failed',
  'cancelled',
  'dead_letter'
);
CREATE TYPE app.incident_status AS ENUM (
  'open',
  'acknowledged',
  'fixed',
  'baseline_approved',
  'ignored'
);
CREATE TYPE app.job_kind AS ENUM ('check', 'notification', 'retention');
CREATE TYPE app.job_status AS ENUM ('queued', 'running', 'succeeded', 'dead_letter');

-- ============ Identity & Private Auth ============
CREATE TABLE app.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email public.citext NOT NULL UNIQUE,
  password_hash text NOT NULL,
  email_verified_at timestamptz,
  display_name varchar(120) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  disabled_at timestamptz
);

CREATE TABLE private.auth_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  session_hash bytea NOT NULL UNIQUE CHECK (octet_length(session_hash) = 32),
  csrf_secret bytea NOT NULL CHECK (octet_length(csrf_secret) = 32),
  expires_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at > created_at)
);
CREATE INDEX auth_sessions_user_idx ON private.auth_sessions(user_id);

CREATE TABLE private.email_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  purpose text NOT NULL CHECK (purpose IN ('verify_email', 'reset_password')),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at > created_at)
);

-- ============ Tenancy ============
CREATE TABLE app.workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name varchar(120) NOT NULL,
  slug varchar(80) NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  plan text NOT NULL DEFAULT 'starter',
  timezone varchar(64) NOT NULL DEFAULT 'UTC',
  monthly_ai_limit integer NOT NULL DEFAULT 100 CHECK (monthly_ai_limit >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE app.workspace_members (
  workspace_id uuid NOT NULL REFERENCES app.workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  role app.member_role NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX workspace_members_user_idx ON app.workspace_members(user_id, workspace_id);

-- ============ Projects & Monitored Pages ============
CREATE TABLE app.projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES app.workspaces(id) ON DELETE CASCADE,
  name varchar(120) NOT NULL,
  site_origin text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  UNIQUE (workspace_id, id)
);

CREATE TABLE app.monitored_pages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  url text NOT NULL,
  normalized_url text NOT NULL,
  label varchar(120),
  enabled boolean NOT NULL DEFAULT true,
  schedule_cron varchar(100),
  next_run_at timestamptz,
  timezone varchar(64) NOT NULL DEFAULT 'UTC',
  mask_selectors jsonb NOT NULL DEFAULT '[]',
  critical_selectors jsonb NOT NULL DEFAULT '[]',
  threshold_pct numeric(5, 2) NOT NULL DEFAULT 0.50 CHECK (threshold_pct BETWEEN 0 AND 100),
  config_version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, normalized_url),
  FOREIGN KEY (workspace_id, project_id) REFERENCES app.projects(workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX monitored_pages_due_idx ON app.monitored_pages(next_run_at) WHERE enabled = true;

-- ============ Baselines, Runs, Diffs, Incidents ============
CREATE TABLE app.baselines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  page_id uuid NOT NULL,
  viewport text NOT NULL CHECK (viewport IN ('desktop', 'mobile')),
  artifact_key text NOT NULL,
  dom_hash text NOT NULL,
  browser_version text NOT NULL,
  mask_config_version integer NOT NULL,
  approved_by uuid NOT NULL REFERENCES app.users(id),
  approved_at timestamptz NOT NULL DEFAULT now(),
  supersedes_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, page_id) REFERENCES app.monitored_pages(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, supersedes_id) REFERENCES app.baselines(workspace_id, id)
);
CREATE INDEX baselines_page_viewport_idx ON app.baselines(workspace_id, page_id, viewport, approved_at DESC);

CREATE TABLE app.check_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  page_id uuid NOT NULL,
  status app.run_status NOT NULL DEFAULT 'queued',
  trigger_source text NOT NULL CHECK (trigger_source IN ('schedule', 'webhook', 'manual')),
  started_at timestamptz,
  finished_at timestamptz,
  pixel_diff_pct numeric(6, 3),
  dom_changed boolean NOT NULL DEFAULT false,
  new_console_errors integer NOT NULL DEFAULT 0,
  critical_network_failures integer NOT NULL DEFAULT 0,
  ai_called boolean NOT NULL DEFAULT false,
  ai_model text,
  failure_code text,
  diagnostics jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, page_id) REFERENCES app.monitored_pages(workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX check_runs_page_created_idx ON app.check_runs(workspace_id, page_id, created_at DESC);

CREATE TABLE app.visual_diffs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  run_id uuid NOT NULL,
  viewport text NOT NULL CHECK (viewport IN ('desktop', 'mobile')),
  baseline_artifact_key text NOT NULL,
  current_artifact_key text NOT NULL,
  diff_artifact_key text,
  pixel_diff_pct numeric(6, 3) NOT NULL,
  findings jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, run_id) REFERENCES app.check_runs(workspace_id, id) ON DELETE CASCADE
);

CREATE TABLE app.incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  page_id uuid NOT NULL,
  first_run_id uuid NOT NULL,
  latest_run_id uuid NOT NULL,
  status app.incident_status NOT NULL DEFAULT 'open',
  severity text NOT NULL CHECK (severity IN ('critical', 'high', 'medium', 'low')),
  title varchar(200) NOT NULL,
  summary text NOT NULL,
  fingerprint text NOT NULL,
  opened_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, page_id) REFERENCES app.monitored_pages(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, first_run_id) REFERENCES app.check_runs(workspace_id, id),
  FOREIGN KEY (workspace_id, latest_run_id) REFERENCES app.check_runs(workspace_id, id)
);
-- Partial unique index: at most one active (open/acknowledged) incident per fingerprint; historical resolved rows do not collide.
CREATE UNIQUE INDEX incidents_one_active_idx
  ON app.incidents(workspace_id, fingerprint)
  WHERE status IN ('open', 'acknowledged');
CREATE INDEX incidents_workspace_status_idx ON app.incidents(workspace_id, status, opened_at DESC);

-- ============ Channels, Outbox, Webhooks, Reports ============
CREATE TABLE app.channels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES app.workspaces(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('email', 'slack_webhook')),
  name varchar(120) NOT NULL,
  secret_ciphertext bytea,
  secret_nonce bytea CHECK (secret_nonce IS NULL OR octet_length(secret_nonce) = 12),
  secret_key_version smallint,
  config_ciphertext bytea NOT NULL,
  config_nonce bytea NOT NULL CHECK (octet_length(config_nonce) = 12),
  config_key_version smallint NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  CHECK ((secret_ciphertext IS NULL) = (secret_nonce IS NULL))
);

CREATE TABLE app.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  incident_id uuid NOT NULL,
  channel_id uuid NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'retry', 'dead_letter')),
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_expires_at timestamptz,
  sent_at timestamptz,
  last_error_code text,
  idempotency_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, idempotency_key),
  FOREIGN KEY (workspace_id, incident_id) REFERENCES app.incidents(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, channel_id) REFERENCES app.channels(workspace_id, id) ON DELETE CASCADE
);
CREATE INDEX notifications_ready_idx ON app.notifications(next_attempt_at) WHERE status IN ('pending', 'retry');

CREATE TABLE app.webhook_triggers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  name varchar(120) NOT NULL,
  token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, project_id) REFERENCES app.projects(workspace_id, id) ON DELETE CASCADE
);

CREATE TABLE app.reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  snapshot jsonb NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_by uuid NOT NULL REFERENCES app.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, project_id) REFERENCES app.projects(workspace_id, id) ON DELETE CASCADE
);

-- ============ Audit, Stats, Job Queue ============
CREATE TABLE app.audit_logs (
  id bigserial PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES app.workspaces(id) ON DELETE CASCADE,
  actor_user_id uuid REFERENCES app.users(id) ON DELETE SET NULL,
  action varchar(80) NOT NULL,
  resource_type varchar(40) NOT NULL,
  resource_id uuid,
  metadata jsonb NOT NULL DEFAULT '{}' CHECK (octet_length(metadata::text) <= 4096),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_ws_time_idx ON app.audit_logs(workspace_id, created_at DESC);

CREATE TABLE app.daily_stats (
  workspace_id uuid NOT NULL REFERENCES app.workspaces(id) ON DELETE CASCADE,
  day date NOT NULL,
  checks_total integer NOT NULL DEFAULT 0,
  regressions integer NOT NULL DEFAULT 0,
  ai_calls integer NOT NULL DEFAULT 0,
  bytes_stored bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (workspace_id, day)
);

CREATE TABLE app.jobs (
  id bigserial PRIMARY KEY,
  workspace_id uuid REFERENCES app.workspaces(id) ON DELETE CASCADE,
  kind app.job_kind NOT NULL,
  payload jsonb NOT NULL,
  status app.job_status NOT NULL DEFAULT 'queued',
  priority smallint NOT NULL DEFAULT 100,
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 4,
  available_at timestamptz NOT NULL DEFAULT now(),
  locked_by text,
  lease_expires_at timestamptz,
  last_error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX jobs_claim_idx ON app.jobs(priority, available_at, id) WHERE status = 'queued';
CREATE INDEX jobs_lease_idx ON app.jobs(lease_expires_at) WHERE status = 'running';

-- ============ Isolated Public Audit Schema ============
CREATE TABLE public_audit.audits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  target_url text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'completed', 'failed')),
  summary jsonb,
  failure_code text,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX public_audits_expires_idx ON public_audit.audits(expires_at);
