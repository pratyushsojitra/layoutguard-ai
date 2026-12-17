-- 0002_functions.sql (run as ra_migrator)
-- Every SECURITY DEFINER function uses a fixed safe search_path, schema-qualified objects,
-- and is explicitly REVOKEd from PUBLIC and GRANTed only to intended runtime roles.

-- ============ Tenant Context Helpers ============
CREATE OR REPLACE FUNCTION app.current_user_id() RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT NULLIF(current_setting('app.user_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION app.current_workspace_id() RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT NULLIF(current_setting('app.workspace_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION app.has_role(p_ws uuid, p_roles app.member_role[]) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, app, public AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.workspace_members m
    WHERE m.workspace_id = p_ws
      AND m.user_id = app.current_user_id()
      AND m.role = ANY (p_roles)
  )
$$;

REVOKE ALL ON FUNCTION app.current_user_id(), app.current_workspace_id(), app.has_role(uuid, app.member_role[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.current_user_id(), app.current_workspace_id(), app.has_role(uuid, app.member_role[]) TO ra_dashboard;

-- ============ Workspace & RBAC Functions ============
CREATE OR REPLACE FUNCTION app.list_my_workspaces()
RETURNS TABLE (id uuid, name text, slug text, plan text, timezone text, role app.member_role)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, app, public AS $$
  SELECT w.id, w.name::text, w.slug::text, w.plan, w.timezone::text, m.role
  FROM app.workspace_members m
  JOIN app.workspaces w ON w.id = m.workspace_id
  WHERE m.user_id = app.current_user_id()
    AND w.deleted_at IS NULL
$$;

CREATE OR REPLACE FUNCTION app.create_workspace(p_name text, p_slug text, p_timezone text DEFAULT 'UTC')
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, app, public AS $$
DECLARE
  v_user uuid := app.current_user_id();
  v_ws uuid;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'authenticated_user_required';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM app.users
    WHERE id = v_user AND email_verified_at IS NOT NULL AND disabled_at IS NULL
  ) THEN
    RAISE EXCEPTION 'verified_account_required';
  END IF;

  INSERT INTO app.workspaces (name, slug, timezone)
  VALUES (trim(p_name), trim(p_slug), COALESCE(NULLIF(trim(p_timezone), ''), 'UTC'))
  RETURNING id INTO v_ws;

  INSERT INTO app.workspace_members (workspace_id, user_id, role)
  VALUES (v_ws, v_user, 'owner');

  RETURN v_ws;
END $$;

CREATE OR REPLACE FUNCTION app.set_member_role(p_ws uuid, p_user uuid, p_role app.member_role)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, app, public AS $$
DECLARE
  v_target_role app.member_role;
BEGIN
  IF NOT app.has_role(p_ws, ARRAY['owner', 'admin']::app.member_role[]) THEN
    RAISE EXCEPTION 'admin_required';
  END IF;

  SELECT role INTO v_target_role
  FROM app.workspace_members
  WHERE workspace_id = p_ws AND user_id = p_user;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'member_not_found';
  END IF;

  IF (p_role = 'owner' OR v_target_role = 'owner')
     AND NOT app.has_role(p_ws, ARRAY['owner']::app.member_role[]) THEN
    RAISE EXCEPTION 'owner_required';
  END IF;

  UPDATE app.workspace_members
  SET role = p_role
  WHERE workspace_id = p_ws AND user_id = p_user;
END $$;

CREATE OR REPLACE FUNCTION app.remove_workspace_member(p_ws uuid, p_user uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, app, public AS $$
DECLARE
  v_target_role app.member_role;
BEGIN
  IF NOT app.has_role(p_ws, ARRAY['owner', 'admin']::app.member_role[]) THEN
    RAISE EXCEPTION 'admin_required';
  END IF;

  SELECT role INTO v_target_role
  FROM app.workspace_members
  WHERE workspace_id = p_ws AND user_id = p_user;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'member_not_found';
  END IF;

  IF v_target_role = 'owner'
     AND NOT app.has_role(p_ws, ARRAY['owner']::app.member_role[]) THEN
    RAISE EXCEPTION 'owner_required';
  END IF;

  DELETE FROM app.workspace_members
  WHERE workspace_id = p_ws AND user_id = p_user;
END $$;

-- Race-safe last-owner guard: locks workspace row before checking remaining owners.
CREATE OR REPLACE FUNCTION app.guard_last_owner()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, app, public AS $$
BEGIN
  IF OLD.role = 'owner' AND (TG_OP = 'DELETE' OR NEW.role <> 'owner') THEN
    PERFORM 1 FROM app.workspaces WHERE id = OLD.workspace_id FOR UPDATE;
    IF FOUND AND NOT EXISTS (
      SELECT 1 FROM app.workspace_members
      WHERE workspace_id = OLD.workspace_id
        AND user_id <> OLD.user_id
        AND role = 'owner'
    ) THEN
      RAISE EXCEPTION 'last_owner_cannot_be_removed';
    END IF;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;

REVOKE ALL ON FUNCTION app.list_my_workspaces(), app.create_workspace(text, text, text),
  app.set_member_role(uuid, uuid, app.member_role), app.remove_workspace_member(uuid, uuid),
  app.guard_last_owner() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.list_my_workspaces(), app.create_workspace(text, text, text),
  app.set_member_role(uuid, uuid, app.member_role), app.remove_workspace_member(uuid, uuid) TO ra_dashboard;

CREATE TRIGGER trg_guard_last_owner
  BEFORE UPDATE OR DELETE ON app.workspace_members
  FOR EACH ROW EXECUTE FUNCTION app.guard_last_owner();

-- ============ Auth Functions (only way ra_dashboard touches users / private.*) ============
CREATE OR REPLACE FUNCTION app.auth_register(p_email text, p_password_hash text, p_display_name text)
RETURNS uuid
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, app, private, public AS $$
  INSERT INTO app.users (email, password_hash, display_name)
  VALUES (trim(p_email)::public.citext, p_password_hash, left(trim(p_display_name), 120))
  ON CONFLICT (email) DO NOTHING
  RETURNING id
$$;

CREATE OR REPLACE FUNCTION app.auth_find_user(p_email text)
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, app, private, public AS $$
  SELECT id FROM app.users
  WHERE email = trim(p_email)::public.citext AND disabled_at IS NULL
$$;

CREATE OR REPLACE FUNCTION app.auth_get_login(p_email text)
RETURNS TABLE (id uuid, password_hash text, email_verified_at timestamptz, disabled_at timestamptz, display_name text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, app, private, public AS $$
  SELECT u.id, u.password_hash, u.email_verified_at, u.disabled_at, u.display_name::text
  FROM app.users u
  WHERE u.email = trim(p_email)::public.citext
$$;

CREATE OR REPLACE FUNCTION app.auth_create_session(
  p_user_id uuid, p_session_hash bytea, p_csrf_secret bytea, p_expires_at timestamptz
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, app, private, public AS $$
DECLARE
  v_id uuid;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM app.users
    WHERE id = p_user_id AND email_verified_at IS NOT NULL AND disabled_at IS NULL
  ) THEN
    RAISE EXCEPTION 'user_not_eligible';
  END IF;

  INSERT INTO private.auth_sessions (user_id, session_hash, csrf_secret, expires_at)
  VALUES (p_user_id, p_session_hash, p_csrf_secret, p_expires_at)
  RETURNING id INTO v_id;

  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION app.auth_lookup_session(p_session_hash bytea)
RETURNS TABLE (session_id uuid, user_id uuid, csrf_secret bytea, expires_at timestamptz, email text, display_name text)
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, app, private, public AS $$
  UPDATE private.auth_sessions s
  SET last_seen_at = now()
  FROM app.users u
  WHERE s.session_hash = p_session_hash
    AND s.revoked_at IS NULL
    AND s.expires_at > now()
    AND u.id = s.user_id
    AND u.disabled_at IS NULL
    AND u.email_verified_at IS NOT NULL
  RETURNING s.id, s.user_id, s.csrf_secret, s.expires_at, u.email::text, u.display_name::text
$$;

CREATE OR REPLACE FUNCTION app.auth_revoke_session(p_session_hash bytea)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, app, private, public AS $$
BEGIN
  UPDATE private.auth_sessions
  SET revoked_at = now()
  WHERE session_hash = p_session_hash AND revoked_at IS NULL;
  RETURN FOUND;
END $$;

CREATE OR REPLACE FUNCTION app.auth_revoke_all_user_sessions(p_user_id uuid)
RETURNS void
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, app, private, public AS $$
  UPDATE private.auth_sessions
  SET revoked_at = now()
  WHERE user_id = p_user_id AND revoked_at IS NULL
$$;

CREATE OR REPLACE FUNCTION app.auth_issue_email_token(
  p_user_id uuid, p_purpose text, p_token_hash bytea, p_expires_at timestamptz
) RETURNS void
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, app, private, public AS $$
  INSERT INTO private.email_tokens (user_id, purpose, token_hash, expires_at)
  VALUES (p_user_id, p_purpose, p_token_hash, p_expires_at)
$$;

CREATE OR REPLACE FUNCTION app.auth_verify_email(p_token_hash bytea)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, app, private, public AS $$
DECLARE
  v_user uuid;
BEGIN
  UPDATE private.email_tokens
  SET consumed_at = now()
  WHERE token_hash = p_token_hash
    AND purpose = 'verify_email'
    AND consumed_at IS NULL
    AND expires_at > now()
  RETURNING user_id INTO v_user;

  IF v_user IS NULL THEN
    RETURN NULL;
  END IF;

  UPDATE app.users
  SET email_verified_at = COALESCE(email_verified_at, now())
  WHERE id = v_user AND disabled_at IS NULL;

  RETURN v_user;
END $$;

CREATE OR REPLACE FUNCTION app.auth_reset_password(p_token_hash bytea, p_new_password_hash text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, app, private, public AS $$
DECLARE
  v_user uuid;
BEGIN
  UPDATE private.email_tokens
  SET consumed_at = now()
  WHERE token_hash = p_token_hash
    AND purpose = 'reset_password'
    AND consumed_at IS NULL
    AND expires_at > now()
  RETURNING user_id INTO v_user;

  IF v_user IS NULL THEN
    RETURN NULL;
  END IF;

  UPDATE app.users SET password_hash = p_new_password_hash WHERE id = v_user;
  UPDATE private.auth_sessions SET revoked_at = now() WHERE user_id = v_user AND revoked_at IS NULL;
  RETURN v_user;
END $$;

REVOKE ALL ON FUNCTION
  app.auth_register(text, text, text),
  app.auth_find_user(text),
  app.auth_get_login(text),
  app.auth_create_session(uuid, bytea, bytea, timestamptz),
  app.auth_lookup_session(bytea),
  app.auth_revoke_session(bytea),
  app.auth_revoke_all_user_sessions(uuid),
  app.auth_issue_email_token(uuid, text, bytea, timestamptz),
  app.auth_verify_email(bytea),
  app.auth_reset_password(bytea, text)
FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  app.auth_register(text, text, text),
  app.auth_find_user(text),
  app.auth_get_login(text),
  app.auth_create_session(uuid, bytea, bytea, timestamptz),
  app.auth_lookup_session(bytea),
  app.auth_revoke_session(bytea),
  app.auth_revoke_all_user_sessions(uuid),
  app.auth_issue_email_token(uuid, text, bytea, timestamptz),
  app.auth_verify_email(bytea),
  app.auth_reset_password(bytea, text)
TO ra_dashboard;

-- ============ Public Report & Webhook Lookup Helpers ============
CREATE OR REPLACE FUNCTION app.get_public_report(p_token_hash bytea)
RETURNS TABLE (project_name text, workspace_name text, snapshot jsonb, created_at timestamptz, expires_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, app, public AS $$
  SELECT p.name::text, w.name::text, r.snapshot, r.created_at, r.expires_at
  FROM app.reports r
  JOIN app.projects p ON p.workspace_id = r.workspace_id AND p.id = r.project_id
  JOIN app.workspaces w ON w.id = r.workspace_id
  WHERE r.token_hash = p_token_hash
    AND r.revoked_at IS NULL
    AND r.expires_at > now()
    AND p.archived_at IS NULL
    AND w.deleted_at IS NULL
$$;

CREATE OR REPLACE FUNCTION app.resolve_webhook_trigger(p_token_hash bytea)
RETURNS TABLE (trigger_id uuid, workspace_id uuid, project_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, app, public AS $$
  SELECT t.id, t.workspace_id, t.project_id
  FROM app.webhook_triggers t
  JOIN app.projects p ON p.workspace_id = t.workspace_id AND p.id = t.project_id
  JOIN app.workspaces w ON w.id = t.workspace_id
  WHERE t.token_hash = p_token_hash
    AND t.enabled = true
    AND p.archived_at IS NULL
    AND w.deleted_at IS NULL
$$;

REVOKE ALL ON FUNCTION app.get_public_report(bytea), app.resolve_webhook_trigger(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.get_public_report(bytea), app.resolve_webhook_trigger(bytea) TO ra_dashboard;
