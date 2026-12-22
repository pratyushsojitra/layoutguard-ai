-- 0019_channel_digest_grants.sql (run as ra_migrator)
-- Grant column-level SELECT/INSERT/UPDATE on digest_enabled for ra_dashboard
-- without exposing ciphertext or nonce columns on app.channels.

GRANT SELECT (digest_enabled), INSERT (digest_enabled), UPDATE (digest_enabled)
  ON app.channels TO ra_dashboard;
