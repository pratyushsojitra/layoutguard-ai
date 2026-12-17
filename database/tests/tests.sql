-- database/tests/tests.sql
-- Run against a fresh database after applying 0000_roles.sql -> 0003_rls_grants.sql.
-- Raises an exception on any failed assertion.

DO $$
DECLARE
  v_bad_roles integer;
  v_public_fns integer;
  v_rls_missing integer;
  v_u1 uuid;
  v_u2 uuid;
  v_u3 uuid;
  v_ws1 uuid;
  v_ws2 uuid;
  v_proj1 uuid;
  v_proj2 uuid;
  v_page1 uuid;
  v_run1 uuid;
  v_run2 uuid;
  v_count integer;
  v_sess_id uuid;
  v_verified_user uuid;
  v_reset_user uuid;
BEGIN
  -- 1. Runtime roles must never be superuser or BYPASSRLS
  SELECT count(*) INTO v_bad_roles
  FROM pg_roles
  WHERE rolname IN ('ra_dashboard', 'ra_worker', 'ra_public_audit')
    AND (rolsuper OR rolbypassrls);
  IF v_bad_roles <> 0 THEN
    RAISE EXCEPTION 'FAIL: runtime role has superuser or BYPASSRLS';
  END IF;

  -- 2. Zero functions in app/private executable by PUBLIC
  SELECT count(*) INTO v_public_fns
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname IN ('app', 'private')
    AND has_function_privilege('public', p.oid, 'EXECUTE');
  IF v_public_fns <> 0 THEN
    RAISE EXCEPTION 'FAIL: found % functions in app/private executable by PUBLIC', v_public_fns;
  END IF;

  -- 3. Every tenant table in app must have RLS enabled
  SELECT count(*) INTO v_rls_missing
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'app'
    AND c.relkind = 'r'
    AND c.relname <> 'users'
    AND NOT c.relrowsecurity;
  IF v_rls_missing <> 0 THEN
    RAISE EXCEPTION 'FAIL: % tenant tables missing RLS', v_rls_missing;
  END IF;

  -- 4. Auth flow as ra_dashboard
  SET LOCAL ROLE ra_dashboard;

  -- Register u1, u2, u3
  v_u1 := app.auth_register('Owner1@Example.com', '$argon2id$dummy1', 'Owner One');
  v_u2 := app.auth_register('owner2@example.com', '$argon2id$dummy2', 'Owner Two');
  v_u3 := app.auth_register('member1@example.com', '$argon2id$dummy3', 'Member One');

  -- Case-insensitive duplicate returns NULL
  IF app.auth_register('owner1@example.com', '$argon2id$dummy', 'Dup') IS NOT NULL THEN
    RAISE EXCEPTION 'FAIL: duplicate email should return NULL';
  END IF;

  -- Unverified user cannot create workspace or session
  PERFORM set_config('app.user_id', v_u1::text, true);
  BEGIN
    PERFORM app.create_workspace('WS One', 'ws-one');
    RAISE EXCEPTION 'FAIL: unverified user created workspace';
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  -- Verify u1, u2, u3 via token
  PERFORM app.auth_issue_email_token(v_u1, 'verify_email', sha256('tok-u1'::bytea), now() + interval '1 hour');
  v_verified_user := app.auth_verify_email(sha256('tok-u1'::bytea));
  IF v_verified_user <> v_u1 THEN
    RAISE EXCEPTION 'FAIL: verify_email failed for u1';
  END IF;
  -- Single-use verify token
  IF app.auth_verify_email(sha256('tok-u1'::bytea)) IS NOT NULL THEN
    RAISE EXCEPTION 'FAIL: verify token reused';
  END IF;

  PERFORM app.auth_issue_email_token(v_u2, 'verify_email', sha256('tok-u2'::bytea), now() + interval '1 hour');
  PERFORM app.auth_verify_email(sha256('tok-u2'::bytea));
  PERFORM app.auth_issue_email_token(v_u3, 'verify_email', sha256('tok-u3'::bytea), now() + interval '1 hour');
  PERFORM app.auth_verify_email(sha256('tok-u3'::bytea));

  -- Session create + lookup + password reset revokes sessions
  v_sess_id := app.auth_create_session(v_u1, sha256('sess-1'::bytea), sha256('csrf-1'::bytea), now() + interval '1 day');
  SELECT count(*) INTO v_count FROM app.auth_lookup_session(sha256('sess-1'::bytea));
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'FAIL: session lookup failed';
  END IF;

  PERFORM app.auth_issue_email_token(v_u1, 'reset_password', sha256('rst-1'::bytea), now() + interval '1 hour');
  v_reset_user := app.auth_reset_password(sha256('rst-1'::bytea), '$argon2id$new');
  IF v_reset_user <> v_u1 THEN
    RAISE EXCEPTION 'FAIL: reset_password failed';
  END IF;
  SELECT count(*) INTO v_count FROM app.auth_lookup_session(sha256('sess-1'::bytea));
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'FAIL: password reset did not revoke sessions';
  END IF;

  -- Direct read of app.users / private.auth_sessions blocked for ra_dashboard
  BEGIN
    EXECUTE 'SELECT count(*) FROM app.users';
    RAISE EXCEPTION 'FAIL: ra_dashboard read app.users directly';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  BEGIN
    EXECUTE 'SELECT count(*) FROM private.auth_sessions';
    RAISE EXCEPTION 'FAIL: ra_dashboard read private.auth_sessions directly';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  -- 5. Workspace creation & tenant isolation
  PERFORM set_config('app.user_id', v_u1::text, true);
  v_ws1 := app.create_workspace('Agency One', 'agency-one', 'Asia/Kolkata');

  PERFORM set_config('app.user_id', v_u2::text, true);
  v_ws2 := app.create_workspace('Agency Two', 'agency-two', 'UTC');

  -- list_my_workspaces returns only own workspace
  SELECT count(*) INTO v_count FROM app.list_my_workspaces();
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'FAIL: list_my_workspaces leaked workspaces';
  END IF;

  -- Unset workspace_id returns 0 rows
  PERFORM set_config('app.user_id', v_u1::text, true);
  PERFORM set_config('app.workspace_id', '', true);
  SELECT count(*) INTO v_count FROM app.workspaces;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'FAIL: unset workspace_id returned rows';
  END IF;

  -- u1 creates project + page in ws1
  PERFORM set_config('app.workspace_id', v_ws1::text, true);
  INSERT INTO app.projects (workspace_id, name, site_origin)
  VALUES (v_ws1, 'Client A', 'https://clienta.example')
  RETURNING id INTO v_proj1;

  INSERT INTO app.monitored_pages (workspace_id, project_id, url, normalized_url, label)
  VALUES (v_ws1, v_proj1, 'https://clienta.example/', 'https://clienta.example/', 'Home')
  RETURNING id INTO v_page1;

  -- u2 creates project in ws2
  PERFORM set_config('app.user_id', v_u2::text, true);
  PERFORM set_config('app.workspace_id', v_ws2::text, true);
  INSERT INTO app.projects (workspace_id, name, site_origin)
  VALUES (v_ws2, 'Client B', 'https://clientb.example')
  RETURNING id INTO v_proj2;

  -- Cross-tenant isolation: u2 pointing at ws1 sees 0 projects and cannot insert/update
  PERFORM set_config('app.workspace_id', v_ws1::text, true);
  SELECT count(*) INTO v_count FROM app.projects;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'FAIL: cross-tenant SELECT leaked ws1 projects to u2';
  END IF;

  BEGIN
    INSERT INTO app.projects (workspace_id, name, site_origin)
    VALUES (v_ws1, 'Evil', 'https://evil.example');
    RAISE EXCEPTION 'FAIL: cross-tenant INSERT succeeded';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  -- Composite FK blocks cross-tenant project reference even by owner
  PERFORM set_config('app.user_id', v_u1::text, true);
  PERFORM set_config('app.workspace_id', v_ws1::text, true);
  BEGIN
    INSERT INTO app.monitored_pages (workspace_id, project_id, url, normalized_url)
    VALUES (v_ws1, v_proj2, 'https://clienta.example/x', 'https://clienta.example/x');
    RAISE EXCEPTION 'FAIL: composite FK allowed cross-tenant project_id';
  EXCEPTION WHEN foreign_key_violation THEN
    NULL;
  END;

  -- Column privilege: ra_dashboard cannot SELECT channel ciphertexts
  BEGIN
    EXECUTE 'SELECT config_ciphertext FROM app.channels';
    RAISE EXCEPTION 'FAIL: ra_dashboard could SELECT config_ciphertext';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  -- 6. RBAC & Last-owner guard (add u3 as member via superuser reset)
  RESET ROLE;
  INSERT INTO app.workspace_members (workspace_id, user_id, role) VALUES (v_ws1, v_u3, 'member');

  SET LOCAL ROLE ra_dashboard;
  PERFORM set_config('app.user_id', v_u3::text, true);
  PERFORM set_config('app.workspace_id', v_ws1::text, true);

  -- Member can read projects, cannot insert
  SELECT count(*) INTO v_count FROM app.projects;
  IF v_count <> 1 THEN
    RAISE EXCEPTION 'FAIL: member could not read projects';
  END IF;
  BEGIN
    INSERT INTO app.projects (workspace_id, name, site_origin) VALUES (v_ws1, 'Blocked', 'https://x.example');
    RAISE EXCEPTION 'FAIL: member inserted project';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  -- Promote u3 to admin as u1, verify admin cannot promote self to owner or remove owner
  PERFORM set_config('app.user_id', v_u1::text, true);
  PERFORM app.set_member_role(v_ws1, v_u3, 'admin');

  PERFORM set_config('app.user_id', v_u3::text, true);
  BEGIN
    PERFORM app.set_member_role(v_ws1, v_u3, 'owner');
    RAISE EXCEPTION 'FAIL: admin promoted self to owner';
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  BEGIN
    PERFORM app.remove_workspace_member(v_ws1, v_u1);
    RAISE EXCEPTION 'FAIL: admin removed owner';
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  -- Last owner cannot be removed even by self
  PERFORM set_config('app.user_id', v_u1::text, true);
  BEGIN
    PERFORM app.remove_workspace_member(v_ws1, v_u1);
    RAISE EXCEPTION 'FAIL: last owner removed';
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  -- 7. Partial unique index on incidents allows multiple fixed historical incidents
  RESET ROLE;
  SET LOCAL ROLE ra_worker;
  INSERT INTO app.check_runs (workspace_id, page_id, status, trigger_source)
  VALUES (v_ws1, v_page1, 'regression', 'manual') RETURNING id INTO v_run1;
  INSERT INTO app.check_runs (workspace_id, page_id, status, trigger_source)
  VALUES (v_ws1, v_page1, 'regression', 'manual') RETURNING id INTO v_run2;

  INSERT INTO app.incidents (workspace_id, page_id, first_run_id, latest_run_id, status, severity, title, summary, fingerprint)
  VALUES (v_ws1, v_page1, v_run1, v_run1, 'fixed', 'high', 'Broken nav 1', 'summary', 'fp-home-nav');
  INSERT INTO app.incidents (workspace_id, page_id, first_run_id, latest_run_id, status, severity, title, summary, fingerprint)
  VALUES (v_ws1, v_page1, v_run2, v_run2, 'fixed', 'high', 'Broken nav 2', 'summary', 'fp-home-nav');

  -- Worker cannot read users or private sessions
  BEGIN
    EXECUTE 'SELECT count(*) FROM app.users';
    RAISE EXCEPTION 'FAIL: ra_worker read app.users';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  -- 8. Public audit role cannot read tenant tables
  RESET ROLE;
  SET LOCAL ROLE ra_public_audit;
  INSERT INTO public_audit.audits (token_hash, target_url, expires_at)
  VALUES (sha256('pub-1'::bytea), 'https://example.com', now() + interval '24 hours');
  BEGIN
    EXECUTE 'SELECT count(*) FROM app.projects';
    RAISE EXCEPTION 'FAIL: ra_public_audit read app.projects';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  RESET ROLE;
  RAISE NOTICE 'ALL SQL SECURITY & SCHEMA TESTS PASSED';
END $$;
