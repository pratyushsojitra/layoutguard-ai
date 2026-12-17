-- 0000_roles.sql (run once as database superuser/admin; NO passwords in git)
-- Runtime roles use NOLOGIN here. Local bootstrap or production secret manager sets passwords via ALTER ROLE ... LOGIN PASSWORD '...'.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ra_migrator') THEN
    CREATE ROLE ra_migrator NOLOGIN NOSUPERUSER NOBYPASSRLS CREATEROLE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ra_dashboard') THEN
    CREATE ROLE ra_dashboard NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ra_worker') THEN
    CREATE ROLE ra_worker NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ra_public_audit') THEN
    CREATE ROLE ra_public_audit NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END $$;

REVOKE ALL ON DATABASE layoutguard FROM PUBLIC;
GRANT CONNECT ON DATABASE layoutguard TO ra_migrator, ra_dashboard, ra_worker, ra_public_audit;

CREATE SCHEMA IF NOT EXISTS app AUTHORIZATION ra_migrator;
CREATE SCHEMA IF NOT EXISTS private AUTHORIZATION ra_migrator;
CREATE SCHEMA IF NOT EXISTS public_audit AUTHORIZATION ra_migrator;

REVOKE ALL ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON SCHEMA app FROM PUBLIC;
REVOKE ALL ON SCHEMA private FROM PUBLIC, ra_dashboard, ra_worker, ra_public_audit;
REVOKE ALL ON SCHEMA public_audit FROM PUBLIC, ra_dashboard, ra_worker;

GRANT USAGE ON SCHEMA public TO ra_migrator, ra_dashboard, ra_worker, ra_public_audit;
GRANT USAGE ON SCHEMA app TO ra_dashboard, ra_worker;
GRANT USAGE ON SCHEMA public_audit TO ra_public_audit;

ALTER ROLE ra_dashboard SET statement_timeout = '8s';
ALTER ROLE ra_dashboard SET idle_in_transaction_session_timeout = '10s';
ALTER ROLE ra_worker SET statement_timeout = '45s';
ALTER ROLE ra_worker SET idle_in_transaction_session_timeout = '15s';
ALTER ROLE ra_public_audit SET statement_timeout = '5s';
ALTER ROLE ra_public_audit SET idle_in_transaction_session_timeout = '5s';
