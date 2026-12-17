-- 0005_google_oauth.sql (run as ra_migrator)
-- Upserts a verified user authenticated via an external OAuth provider (e.g. Google).

CREATE OR REPLACE FUNCTION app.auth_upsert_oauth_user(
  p_email text,
  p_display_name text,
  p_fallback_password_hash text
) RETURNS TABLE (id uuid, email text, display_name text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, app, private, public AS $$
DECLARE
  v_id uuid;
  v_email text;
  v_name text;
  v_disabled timestamptz;
BEGIN
  SELECT u.id, u.email::text, u.display_name::text, u.disabled_at
  INTO v_id, v_email, v_name, v_disabled
  FROM app.users u
  WHERE u.email = trim(p_email)::public.citext;

  IF v_id IS NOT NULL THEN
    IF v_disabled IS NOT NULL THEN
      RAISE EXCEPTION 'user_disabled';
    END IF;

    UPDATE app.users
    SET email_verified_at = COALESCE(email_verified_at, now())
    WHERE app.users.id = v_id AND email_verified_at IS NULL;

    RETURN QUERY SELECT v_id, v_email, v_name;
    RETURN;
  END IF;

  INSERT INTO app.users (email, password_hash, display_name, email_verified_at)
  VALUES (
    trim(p_email)::public.citext,
    p_fallback_password_hash,
    left(COALESCE(NULLIF(trim(p_display_name), ''), split_part(trim(p_email), '@', 1)), 120),
    now()
  )
  RETURNING app.users.id, app.users.email::text, app.users.display_name::text
  INTO v_id, v_email, v_name;

  RETURN QUERY SELECT v_id, v_email, v_name;
END $$;

REVOKE ALL ON FUNCTION app.auth_upsert_oauth_user(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.auth_upsert_oauth_user(text, text, text) TO ra_dashboard;
